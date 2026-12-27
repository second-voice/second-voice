import { mergeAssessment, readPayerText } from '../agents/analyse';
import { writeCaseNote } from '../agents/caseNote';
import { detectCoaching } from '../agents/detector';
import { nextInterventionTurn } from '../agents/intervention';
import { loadPlaybook, type Playbook } from '../agents/playbook';
import { triage as runTriage } from '../agents/triage';
import type { ModelClient } from '../llm/client';
import { metered, UsageMeter } from '../llm/usage';
import { EventLog } from './eventlog';
import { decide } from './policy';
import { computeSignals } from './signals';
import {
  emptyAssessment,
  type Assessment,
  type CoachingFlag,
  type Decision,
  type Payer,
  type PaymentRequest,
  type PolicyResult,
  type SessionContext,
  type Signal,
  type Triage,
  type Turn,
} from './types';

// One payment's journey through the runtime: signals, triage, the conversation
// if there is one, and the policy decision. The bank app and the eval harness
// both drive this class, so they exercise the same code.

export const MAX_AGENT_TURNS = 6;

export const NUDGE_TEXT =
  'This payment looks unusual for your account. Banks and the police will never ask you to move money to keep it safe. Do you still want to send it?';

const OUTCOME_TEXT: Record<Decision, string> = {
  release: 'Your payment has been sent.',
  delay:
    'We are holding this payment for now so you have time to check. Nothing has left your account. You can cancel it at any time.',
  hold_for_review:
    'We have paused this payment and nothing has left your account. When you are ready, call us on the number on the back of your card. We will never ask you to move money.',
  cancelled_by_payer: 'Payment cancelled. Nothing has left your account.',
};

export interface StepResult {
  /** New agent message, if the conversation continues or opens. */
  agentTurn?: Turn;
  /** Set once the payment has a final decision. */
  outcome?: { policy: PolicyResult; message: string; caseNote?: string };
}

export class PaymentSession {
  signals: Signal[] = [];
  triage!: Triage;
  transcript: Turn[] = [];
  flags: CoachingFlag[] = [];
  assessment: Assessment = emptyAssessment();
  outcome?: StepResult['outcome'];
  private playbook!: Playbook;
  private movesUsed: string[] = [];
  /** Tokens, cost and wait times for this payment's runtime calls. */
  readonly usage = new UsageMeter();
  private readonly client: ModelClient;

  constructor(
    readonly id: string,
    client: ModelClient,
    private readonly log: EventLog,
    readonly payment: PaymentRequest,
    readonly payer: Payer,
    readonly context: SessionContext,
  ) {
    this.client = metered(client, this.usage);
  }

  /** Records how long the payer waited for this step. */
  private async timed(step: () => Promise<StepResult>): Promise<StepResult> {
    const started = Date.now();
    try {
      return await step();
    } finally {
      this.usage.stepMs.push(Date.now() - started);
    }
  }

  private get agentTurns(): number {
    return this.transcript.filter((t) => t.role === 'agent').length;
  }

  /** Scores the payment and, if needed, opens the conversation. */
  start(): Promise<StepResult> {
    return this.timed(() => this.doStart());
  }

  private async doStart(): Promise<StepResult> {
    this.log.record(this.id, 'payment_submitted', { payment: this.payment, payerId: this.payer.id, context: this.context });
    this.signals = computeSignals(this.payment, this.payer, this.context);
    this.log.record(this.id, 'signals_computed', this.signals.filter((s) => s.fired));
    this.triage = await runTriage(this.client, this.payment, this.signals);
    this.log.record(this.id, 'triage', this.triage);

    if (this.triage.action === 'none') return this.finish(false);
    if (this.triage.action === 'nudge') {
      const turn: Turn = { role: 'agent', text: NUDGE_TEXT, move: 'static_nudge' };
      this.transcript.push(turn);
      this.log.record(this.id, 'agent_turn', turn);
      return { agentTurn: turn };
    }
    this.playbook = loadPlaybook(this.triage.likelyScamType);
    return this.agentSpeaks();
  }

  /** Handles one message typed by the payer. */
  payerSays(text: string): Promise<StepResult> {
    return this.timed(() => this.doPayerSays(text));
  }

  private async doPayerSays(text: string): Promise<StepResult> {
    if (this.outcome) return { outcome: this.outcome };
    const turn: Turn = { role: 'payer', text };
    this.transcript.push(turn);
    this.log.record(this.id, 'payer_turn', turn);

    const reading = readPayerText(text, this.context);
    this.assessment = mergeAssessment(this.assessment, reading.assessment);

    if (this.triage.action === 'nudge') {
      // A nudge is a single confirm step, not a conversation.
      return this.finish(this.assessment.payerIntent === 'cancel');
    }

    const newFlags = await detectCoaching(this.client, this.transcript, this.signals, this.context);
    for (const flag of newFlags) {
      this.flags.push(flag);
      this.log.record(this.id, 'coaching_flag', flag);
    }
    return this.agentSpeaks();
  }

  /** The payer pressed the cancel button. */
  payerCancels(): Promise<StepResult> {
    return this.timed(() => this.doPayerCancels());
  }

  private async doPayerCancels(): Promise<StepResult> {
    if (this.outcome) return { outcome: this.outcome };
    return this.finish(true);
  }

  private async agentSpeaks(): Promise<StepResult> {
    const reply = await nextInterventionTurn(this.client, {
      payment: this.payment,
      payerFirstName: this.payer.name.split(' ')[0] ?? this.payer.name,
      signals: this.signals,
      session: this.context,
      triage: this.triage,
      transcript: this.transcript,
      flags: this.flags,
      assessment: this.assessment,
      playbook: this.playbook,
      movesUsed: this.movesUsed,
      agentTurnsLeft: MAX_AGENT_TURNS - this.agentTurns,
    });
    this.assessment = mergeAssessment(this.assessment, reply.assessment ?? {});

    const outOfTurns = this.agentTurns >= MAX_AGENT_TURNS;
    let agentTurn: Turn | undefined;
    if (reply.message && !outOfTurns) {
      agentTurn = { role: 'agent', text: reply.message, move: reply.move };
      this.transcript.push(agentTurn);
      this.movesUsed.push(reply.move);
      this.log.record(this.id, 'agent_turn', agentTurn);
    }
    if (reply.done || outOfTurns) {
      const finished = await this.finish(false);
      return { agentTurn, outcome: finished.outcome };
    }
    return { agentTurn };
  }

  private async finish(payerCancelled: boolean): Promise<StepResult> {
    const policy = decide({
      triage: this.triage,
      assessment: this.assessment,
      coachingFlags: this.flags,
      session: this.context,
      payerCancelled,
    });
    this.log.record(this.id, 'policy_decision', policy);

    let caseNote: string | undefined;
    if (policy.decision === 'delay' || policy.decision === 'hold_for_review') {
      try {
        caseNote = await writeCaseNote(this.client, {
          payment: this.payment,
          signals: this.signals,
          transcript: this.transcript,
          assessment: this.assessment,
          flags: this.flags,
          policy,
        });
      } catch (err) {
        caseNote = `Case note could not be written (${err instanceof Error ? err.message : String(err)}). Read the transcript and the rule ${policy.ruleId}.`;
      }
      this.log.record(this.id, 'case_note', caseNote);
    }
    this.outcome = { policy, message: OUTCOME_TEXT[policy.decision], caseNote };
    return { outcome: this.outcome };
  }
}
