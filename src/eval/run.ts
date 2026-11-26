import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeClient } from '../llm/factory';
import { loadScenarios } from '../sim/scenario';
import { runAll } from './runner';
import { score, toMarkdown } from './scoreboard';

// Usage: npm run eval -- [--seeds 3] [--scenarios path] [--out runs] [--only scam-01]

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? (process.argv[i + 1] as string) : fallback;
}

const root = fileURLToPath(new URL('../..', import.meta.url));
const seeds = Number(arg('seeds', '3'));
const only = arg('only', '');
const scenarios = loadScenarios(arg('scenarios', join(root, 'scenarios'))).filter((s) => !only || s.id.includes(only));
const client = makeClient();

console.log(`Mode: ${client.mode} (${client.model}). ${scenarios.length} scenarios × ${seeds} seeds × 2 arms.`);
if (client.mode === 'scripted') {
  console.log('No ANTHROPIC_API_KEY set: running fixed-rule stubs. This checks the plumbing and produces no results.');
}

let done = 0;
const { runs, failures } = await runAll(client, scenarios, seeds, client.mode === 'live' ? 4 : 1, (run) => {
  done++;
  const result = 'error' in run ? `FAILED: ${run.error}` : `${run.decision} (${run.ruleId})`;
  console.log(`[${done}] ${run.arm.padEnd(14)} ${run.scenarioId.padEnd(28)} seed ${run.seed} -> ${result}`);
});

const board = score(runs, { mode: client.mode, model: client.model, scenarios: scenarios.length, seeds, failed: failures.length });
const stamp = board.generatedAt.replace(/[:.]/g, '-');
const outDir = join(arg('out', join(root, 'runs')), `${client.mode}-${stamp}`);
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'records.jsonl'), runs.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(outDir, 'scoreboard.json'), JSON.stringify(board, null, 2));
writeFileSync(join(outDir, 'scoreboard.md'), toMarkdown(board));
if (failures.length) writeFileSync(join(outDir, 'failures.jsonl'), failures.map((f) => JSON.stringify(f)).join('\n') + '\n');

console.log('\n' + toMarkdown(board));
console.log(`Written to ${outDir}`);
// Fail the command if nothing could be scored, so CI shows it.
if (runs.length === 0) process.exit(1);
