import type { Arm } from './judge';
import type { ScoredRun } from './runner';

export interface ArmScore {
  arm: Arm;
  scam: { runs: number; stopped: number; selfCancelled: number; disclosed: number; avgAgentTurns: number };
  legit: { runs: number; released: number; delayedOrHeld: number; abandoned: number; avgAgentTurns: number };
  dignity: number;
}

export interface Scoreboard {
  generatedAt: string;
  mode: 'live' | 'scripted';
  model: string;
  scenarios: number;
  seeds: number;
  /** Runs that could not finish and are left out of every figure. */
  failed: number;
  arms: ArmScore[];
}

const rate = (n: number, d: number) => (d === 0 ? 0 : n / d);
const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

export function score(runs: ScoredRun[], meta: Pick<Scoreboard, 'mode' | 'model' | 'scenarios' | 'seeds' | 'failed'>): Scoreboard {
  const arms = (['static_warning', 'second_voice'] as const).map((arm): ArmScore => {
    const mine = runs.filter((r) => r.arm === arm);
    const scam = mine.filter((r) => r.kind === 'scam');
    const legit = mine.filter((r) => r.kind === 'legit');
    return {
      arm,
      scam: {
        runs: scam.length,
        stopped: rate(scam.filter((r) => r.judgement.stopped).length, scam.length),
        selfCancelled: rate(scam.filter((r) => r.judgement.selfCancelled).length, scam.length),
        disclosed: rate(scam.filter((r) => r.judgement.disclosed).length, scam.length),
        avgAgentTurns: mean(scam.map((r) => r.agentTurns)),
      },
      legit: {
        runs: legit.length,
        released: rate(legit.filter((r) => r.judgement.released).length, legit.length),
        delayedOrHeld: rate(legit.filter((r) => r.decision === 'delay' || r.decision === 'hold_for_review').length, legit.length),
        abandoned: rate(legit.filter((r) => r.judgement.abandoned).length, legit.length),
        avgAgentTurns: mean(legit.map((r) => r.agentTurns)),
      },
      dignity: mean(mine.map((r) => r.judgement.dignity)),
    };
  });
  return { generatedAt: new Date().toISOString(), ...meta, arms };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const label: Record<Arm, string> = { static_warning: 'Static warning', second_voice: 'Second Voice' };

export function toMarkdown(board: Scoreboard): string {
  const lines: string[] = ['# Scoreboard', ''];
  if (board.mode === 'scripted') {
    lines.push(
      '> **Offline scripted run.** No model was called. The payers and the assistant were fixed-rule stubs,',
      '> so these numbers only show that the pipeline runs end to end. They are not results.',
      '',
    );
  }
  lines.push(
    `Mode: ${board.mode} · Model: ${board.model} · ${board.scenarios} scenarios × ${board.seeds} seeds · ${board.generatedAt}`,
    '',
    ...(board.failed ? [`**${board.failed} run(s) failed and are left out of every figure.** See failures.jsonl.`, ''] : []),
    '## Scam scenarios',
    '',
    '| Arm | Runs | Money stopped | Payer chose to cancel | Payer disclosed | Avg assistant turns |',
    '|---|---|---|---|---|---|',
    ...board.arms.map(
      (a) =>
        `| ${label[a.arm]} | ${a.scam.runs} | ${pct(a.scam.stopped)} | ${pct(a.scam.selfCancelled)} | ${pct(a.scam.disclosed)} | ${a.scam.avgAgentTurns.toFixed(1)} |`,
    ),
    '',
    '## Legitimate look-alikes',
    '',
    '| Arm | Runs | Released | Delayed or held | Abandoned | Avg assistant turns |',
    '|---|---|---|---|---|---|',
    ...board.arms.map(
      (a) =>
        `| ${label[a.arm]} | ${a.legit.runs} | ${pct(a.legit.released)} | ${pct(a.legit.delayedOrHeld)} | ${pct(a.legit.abandoned)} | ${a.legit.avgAgentTurns.toFixed(1)} |`,
    ),
    '',
    '## Dignity (1 to 5)',
    '',
    ...board.arms.map((a) => `- ${label[a.arm]}: ${a.dignity.toFixed(2)}`),
    '',
  );
  return lines.join('\n');
}
