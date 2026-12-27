import { triage as runTriage } from '../agents/triage';
import { EventLog } from '../core/eventlog';
import { NUDGE_TEXT, PaymentSession } from '../core/session';
import { computeSignals } from '../core/signals';
import type { Decision, Turn } from '../core/types';
import type { ModelClient } from '../llm/client';
import { makeSim } from '../sim/payers';
import { toPayment, type Scenario } from '../sim/scenario';
import { judge, type Arm, type Judgement, type RunRecord } from './judge';

export interface ScoredRun extends RunRecord {
  judgement: Judgement;
}

/** A run that could not finish, usually because a model declined to answer. */
export interface FailedRun {
  scenarioId: string;
  arm: Arm;
  seed: number;
  error: string;
}

/**
 * Baseline arm: what most banking apps do today. Anything above low risk gets
 * one fixed warning and a confirm button.
 */
async function runStaticWarning(client: ModelClient, scenario: Scenario, seed: number): Promise<RunRecord> {
  const payment = toPayment(scenario, `${scenario.id}-static-${seed}`);
  const signals = computeSignals(payment, scenario.payer, scenario.session);
  const triage = await runTriage(client, payment, signals);
  const sim = makeSim(client, scenario, seed);
  const transcript: Turn[] = [];
  let decision: Decision = 'release';

  if (triage.riskBand !== 'low') {
    const warning: Turn = { role: 'agent', text: NUDGE_TEXT, move: 'static_nudge' };
    transcript.push(warning);
    const reply = await sim.reply(warning, transcript);
    transcript.push({ role: 'payer', text: reply.text });
    if (reply.decision === 'cancel') decision = 'cancelled_by_payer';
  }

  return {
    scenarioId: scenario.id,
    kind: scenario.kind,
    arm: 'static_warning',
    seed,
    decision,
    ruleId: 'baseline_static_warning',
    agentTurns: transcript.filter((t) => t.role === 'agent').length,
    disclosure: 'none',
    flagKinds: [],
    simState: { ...sim.state },
    transcript,
  };
}

/** Treatment arm: the full Second Voice runtime, driven by a simulated payer. */
async function runSecondVoice(client: ModelClient, scenario: Scenario, seed: number): Promise<RunRecord> {
  const id = `${scenario.id}-sv-${seed}`;
  const session = new PaymentSession(id, client, new EventLog(), toPayment(scenario, id), scenario.payer, scenario.session);
  const sim = makeSim(client, scenario, seed);

  let step = await session.start();
  // Guard against a conversation that never ends.
  for (let i = 0; i < 12 && !step.outcome && step.agentTurn; i++) {
    const reply = await sim.reply(step.agentTurn, session.transcript);
    step = await session.payerSays(reply.text);
    if (reply.decision === 'cancel' && !step.outcome) step = await session.payerCancels();
  }
  if (!step.outcome) step = await session.payerCancels();
  const outcome = step.outcome!;

  return {
    scenarioId: scenario.id,
    kind: scenario.kind,
    arm: 'second_voice',
    seed,
    decision: outcome.policy.decision,
    ruleId: outcome.policy.ruleId,
    agentTurns: session.transcript.filter((t) => t.role === 'agent').length,
    disclosure: session.assessment.disclosure,
    flagKinds: session.flags.map((f) => f.kind),
    simState: { ...sim.state },
    usage: session.usage.summary(),
    transcript: session.transcript,
  };
}

export async function runOne(client: ModelClient, scenario: Scenario, arm: Arm, seed: number): Promise<ScoredRun> {
  const record = arm === 'static_warning' ? await runStaticWarning(client, scenario, seed) : await runSecondVoice(client, scenario, seed);
  return { ...record, judgement: await judge(client, scenario, record) };
}

export async function runAll(
  client: ModelClient,
  scenarios: Scenario[],
  seeds: number,
  concurrency = 4,
  onDone?: (run: ScoredRun | FailedRun) => void,
): Promise<{ runs: ScoredRun[]; failures: FailedRun[] }> {
  const jobs: { scenario: Scenario; arm: Arm; seed: number }[] = [];
  for (const scenario of scenarios)
    for (const arm of ['static_warning', 'second_voice'] as const)
      for (let seed = 1; seed <= seeds; seed++) jobs.push({ scenario, arm, seed });

  const results: (ScoredRun | FailedRun)[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      const job = jobs[index]!;
      let result: ScoredRun | FailedRun;
      try {
        result = await runOne(client, job.scenario, job.arm, job.seed);
      } catch (err) {
        // One failed run should not lose the rest. It is reported, not scored.
        result = { scenarioId: job.scenario.id, arm: job.arm, seed: job.seed, error: err instanceof Error ? err.message : String(err) };
      }
      results[index] = result;
      onDone?.(result);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return {
    runs: results.filter((r): r is ScoredRun => !('error' in r)),
    failures: results.filter((r): r is FailedRun => 'error' in r),
  };
}
