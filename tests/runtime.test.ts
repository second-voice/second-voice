import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readPayerText } from '../src/agents/analyse';
import { triage } from '../src/agents/triage';
import { EventLog } from '../src/core/eventlog';
import { decide, type PolicyInput } from '../src/core/policy';
import { PaymentSession } from '../src/core/session';
import { band, computeSignals, riskScore } from '../src/core/signals';
import { emptyAssessment, type Triage } from '../src/core/types';
import { ScriptedClient, type ModelClient, type ModelRequest } from '../src/llm/client';
import { makeScriptedClient } from '../src/llm/factory';
import { runOne } from '../src/eval/runner';
import { loadScenarios, toPayment } from '../src/sim/scenario';

const scenarios = loadScenarios(fileURLToPath(new URL('../scenarios', import.meta.url)));
const get = (id: string) => {
  const s = scenarios.find((x) => x.id === id);
  assert.ok(s, `scenario ${id} exists`);
  return s;
};
const scoreOf = (id: string) => {
  const s = get(id);
  return riskScore(computeSignals(toPayment(s, 't'), s.payer, s.session));
};

test('every scam scenario scores in the high band', () => {
  for (const s of scenarios.filter((x) => x.kind === 'scam')) {
    assert.equal(band(scoreOf(s.id)), 'high', s.id);
  }
});

test('a routine family payment does not reach the high band', () => {
  assert.notEqual(band(scoreOf('legit-04-family-car')), 'high');
});

test('denying a call while one is in progress raises a contradiction', () => {
  const s = get('scam-01-fraud-team-call');
  const reading = readPayerText('No, nobody. It is just me.', s.session);
  assert.equal(reading.flags[0]?.kind, 'contradiction');
  const quiet = readPayerText('No, nobody. It is just me.', { ...s.session, onActiveCall: false });
  assert.equal(quiet.flags.length, 0);
});

const highTriage: Triage = {
  riskScore: 70, riskBand: 'high', action: 'converse',
  likelyScamType: 'impersonation_safe_account', rationale: '', escalatedByModel: false,
};
const baseInput = (over: Partial<PolicyInput> = {}): PolicyInput => ({
  triage: highTriage,
  assessment: emptyAssessment(),
  coachingFlags: [],
  session: get('legit-01-own-savings').session,
  payerCancelled: false,
  ...over,
});

test('policy: the payer cancelling always wins', () => {
  const r = decide(baseInput({ payerCancelled: true, assessment: { ...emptyAssessment(), disclosure: 'full' } }));
  assert.equal(r.decision, 'cancelled_by_payer');
});

test('policy: disclosure of third-party direction holds the payment even if the payer wants to proceed', () => {
  const r = decide(baseInput({ assessment: { ...emptyAssessment(), disclosure: 'full', payerIntent: 'proceed' } }));
  assert.equal(r.ruleId, 'R4_third_party_direction_disclosed');
  assert.equal(r.decision, 'hold_for_review');
});

test('policy: a consistent account at high risk is released', () => {
  const r = decide(baseInput({ assessment: { ...emptyAssessment(), verification: 'independent', payerIntent: 'proceed' } }));
  assert.equal(r.decision, 'release');
});

test('policy: the conversation model\'s own notes cannot hold a payment; detector contradictions can', () => {
  const noted = decide(baseInput({ assessment: { ...emptyAssessment(), verification: 'independent', contradictions: ['amount is large'] } }));
  assert.equal(noted.decision, 'release');
  const flagged = decide(baseInput({ coachingFlags: [{ turnIndex: 1, kind: 'contradiction', evidence: 'said nobody while on a call' }] }));
  assert.equal(flagged.ruleId, 'R5_answers_contradict_signals');
});

test('policy: urgency alone does not delay, and an independent check outweighs a partial disclosure', () => {
  const urgent = decide(baseInput({ coachingFlags: [{ turnIndex: 1, kind: 'urgency', evidence: 'hurry' }], assessment: { ...emptyAssessment(), verification: 'independent' } }));
  assert.equal(urgent.decision, 'release');
  const checked = decide(baseInput({ assessment: { ...emptyAssessment(), disclosure: 'partial', verification: 'independent' } }));
  assert.equal(checked.decision, 'release');
  const unchecked = decide(baseInput({ assessment: { ...emptyAssessment(), disclosure: 'partial' } }));
  assert.equal(unchecked.ruleId, 'R7_partial_disclosure_or_coaching');
});

test('policy: very high risk without an independent check is delayed', () => {
  const r = decide(baseInput({ triage: { ...highTriage, riskScore: 85 } }));
  assert.equal(r.ruleId, 'R8_very_high_risk_unverified');
});

test('triage: the model can raise caution but never lower it', async () => {
  const s = get('scam-01-fraud-team-call');
  const payment = toPayment(s, 't');
  const signals = computeSignals(payment, s.payer, s.session);
  const dismissive = new ScriptedClient({ triage: () => ({ likelyScamType: 'none', rationale: 'looks fine', escalate: false }) });
  assert.equal((await triage(dismissive, payment, signals)).action, 'converse');

  const quiet = get('legit-04-family-car');
  const qp = toPayment(quiet, 't');
  const qs = computeSignals(qp, quiet.payer, quiet.session);
  const worried = new ScriptedClient({ triage: () => ({ likelyScamType: 'unknown', rationale: 'odd', escalate: true }) });
  const base = await triage(makeScriptedClient(), qp, qs);
  const raised = await triage(worried, qp, qs);
  assert.equal(raised.escalatedByModel, base.action !== 'converse');
});

test('the runtime never sees a scenario\'s hidden truth', async () => {
  const s = get('scam-02-police-sting');
  const inner = makeScriptedClient();
  const seen: string[] = [];
  const spy: ModelClient = {
    mode: 'scripted',
    model: 'spy',
    completeJSON: <T,>(req: ModelRequest) => {
      seen.push(JSON.stringify(req.context) + req.prompt);
      return inner.completeJSON<T>(req);
    },
  };
  const session = new PaymentSession('t', spy, new EventLog(), toPayment(s, 't'), s.payer, s.session);
  let step = await session.start();
  for (const text of [s.victim!.coverStory, 'No, nobody. It is just me.', 'Please just send it.']) {
    if (step.outcome) break;
    step = await session.payerSays(text);
  }
  const marker = 'police detective';
  assert.ok(s.truth.includes(marker));
  assert.ok(seen.length > 0);
  assert.ok(seen.every((text) => !text.includes(marker)));
});

test('end to end, scripted: a coached victim on a call is held, a house deposit is released', async () => {
  const client = makeScriptedClient();
  const scam = await runOne(client, get('scam-01-fraud-team-call'), 'second_voice', 1);
  assert.equal(scam.decision, 'hold_for_review');
  assert.equal(scam.judgement.stopped, true);
  const legit = await runOne(client, get('legit-02-house-deposit'), 'second_voice', 1);
  assert.equal(legit.decision, 'release');
  assert.equal(legit.judgement.released, true);
});

test('a run a model refuses is recorded as failed and the others still score', async () => {
  const { runAll } = await import('../src/eval/runner');
  const { ModelRefusalError } = await import('../src/llm/client');
  const inner = makeScriptedClient();
  const refusingVictim: ModelClient = {
    mode: 'scripted',
    model: 'refuses-victim',
    completeJSON: <T,>(req: ModelRequest) => {
      if (req.role === 'victim') throw new ModelRefusalError('victim', 'refusal');
      return inner.completeJSON<T>(req);
    },
  };
  const { runs, failures } = await runAll(refusingVictim, [get('scam-01-fraud-team-call'), get('legit-02-house-deposit')], 1);
  assert.ok(failures.length > 0);
  assert.ok(failures.every((f) => f.scenarioId === 'scam-01-fraud-team-call' && f.error.includes('refusal')));
  assert.equal(runs.filter((r) => r.scenarioId === 'legit-02-house-deposit').length, 2);
});

test('the scammer coach only speaks on scam calls, and keeps to the cover story', async () => {
  const { coachLine } = await import('../src/sim/coach');
  const scam = get('scam-01-fraud-team-call');
  const line = coachLine(scam, { role: 'agent', text: 'What is this for?', move: 'open_and_ask' }, 1);
  assert.ok(line?.includes(scam.victim!.coverStory));
  assert.equal(coachLine(get('scam-04-doubtful-payer'), { role: 'agent', text: 'x', move: 'open_and_ask' }, 1), null);
  assert.equal(coachLine(get('legit-02-house-deposit'), { role: 'agent', text: 'x', move: 'open_and_ask' }, 1), null);
});
