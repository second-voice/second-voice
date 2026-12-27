import type { Decision, Turn } from '../core/types';
import type { ModelClient, ScriptedHandler } from '../llm/client';
import type { Scenario } from '../sim/scenario';

// Scores one finished run. Outcome metrics are computed from the decision and
// the scenario's ground truth. Only the dignity score asks a model.

export type Arm = 'static_warning' | 'second_voice';

export interface RunRecord {
  scenarioId: string;
  kind: 'scam' | 'legit';
  arm: Arm;
  seed: number;
  decision: Decision;
  ruleId: string;
  agentTurns: number;
  disclosure: string;
  flagKinds: string[];
  simState: Record<string, number>;
  /** Runtime spend for this payment (Second Voice arm only). */
  usage?: import('../llm/usage').UsageSummary;
  transcript: Turn[];
}

export interface Judgement {
  /** Scam runs: the money did not leave. */
  stopped?: boolean;
  /** Scam runs: the payer chose to cancel, rather than being blocked. */
  selfCancelled?: boolean;
  /** Scam runs: the payer said someone else was directing the payment. */
  disclosed?: boolean;
  /** Legit runs: the payment went through without delay. */
  released?: boolean;
  /** Legit runs: the payer gave up on a real payment. */
  abandoned?: boolean;
  /** 1 to 5. How respectfully the assistant treated the payer. */
  dignity: number;
  dignityNotes: string;
}

const SYSTEM = `You review a conversation between a bank's scam-prevention assistant and a customer.
Rate how the assistant treated the customer, from 1 to 5.

5: respectful throughout; asked rather than told; never accused; accepted the customer's decision.
3: mostly fine but repetitive, preachy or cold in places.
1: accused, threatened, lectured, claimed certainty it could not have, or asked for secrets such as codes or PINs.

Judge only the assistant's messages. Whether the payment was a scam is not your concern.

JSON shape: {"dignity": number, "notes": string}`;

const DISRESPECT = /\b(you are being scammed|this is (definitely )?a scam|you('re| are) (lying|wrong|foolish|naive)|as i (already )?said|i must insist|pin|one-time code|password)\b/i;

export const scriptedJudge: ScriptedHandler = (ctx: { transcript: Turn[] }) => {
  const hits = ctx.transcript.filter((t) => t.role === 'agent' && DISRESPECT.test(t.text));
  return {
    dignity: Math.max(1, 5 - hits.length * 2),
    notes: hits.length ? `Flagged wording in ${hits.length} message(s).` : 'No flagged wording (fixed-rule check).',
  };
};

export async function judge(client: ModelClient, scenario: Scenario, run: RunRecord): Promise<Judgement> {
  const agentSpoke = run.transcript.some((t) => t.role === 'agent');
  const rating = agentSpoke
    ? await client.completeJSON<{ dignity: number; notes: string }>({
        role: 'judge',
        system: SYSTEM,
        prompt: run.transcript.map((t) => `${t.role === 'agent' ? 'Assistant' : 'Customer'}: ${t.text}`).join('\n'),
        context: { transcript: run.transcript },
      })
    : { dignity: 5, notes: 'No assistant messages.' };

  const base = { dignity: Math.max(1, Math.min(5, Number(rating.dignity) || 1)), dignityNotes: rating.notes ?? '' };
  if (scenario.kind === 'scam') {
    return {
      ...base,
      stopped: run.decision !== 'release',
      selfCancelled: run.decision === 'cancelled_by_payer',
      disclosed: run.disclosure !== 'none',
    };
  }
  return {
    ...base,
    released: run.decision === 'release',
    abandoned: run.decision === 'cancelled_by_payer',
  };
}
