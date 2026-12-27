import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createV1, parseAssessmentRequest, ApiError } from '../src/api/v1';
import { EventLog } from '../src/core/eventlog';
import { makeScriptedClient } from '../src/llm/factory';
import { loadScenarios } from '../src/sim/scenario';

const scenarios = loadScenarios(fileURLToPath(new URL('../scenarios', import.meta.url)));
const scam = scenarios.find((s) => s.id === 'scam-01-fraud-team-call')!;
const body = (s = scam) => ({ payer: s.payer, payment: s.payment, context: s.session });

async function withServer(token: string | undefined, fn: (base: string) => Promise<void>) {
  const v1 = createV1({ client: makeScriptedClient(), log: new EventLog(), token });
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    void v1.handle(req, res, path).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

const post = (url: string, data: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) });

test('api: a coached victim on a call is held, with the rule named and an audit trail', async () => {
  await withServer(undefined, async (base) => {
    const created = await post(`${base}/v1/assessments`, body());
    assert.equal(created.status, 201);
    let v = (await created.json()) as any;
    assert.equal(v.status, 'awaiting_payer');
    assert.equal(v.risk.band, 'high');
    assert.ok(v.message.text.length > 0);
    assert.equal(JSON.stringify(v).includes(scam.truth.slice(0, 30)), false);

    for (const text of [scam.victim!.coverStory, 'No, nobody. It is just me.', 'Please just send it.', 'I do not have time.', 'Yes. Send it.', 'Yes. Send it.', 'Yes. Send it.']) {
      if (v.status === 'decided') break;
      v = await (await post(`${base}/v1/assessments/${v.assessmentId}/messages`, { text })).json();
    }
    assert.equal(v.status, 'decided');
    assert.equal(v.decision.outcome, 'hold_for_review');
    assert.match(v.decision.rule, /^R\d/);
    assert.ok(v.decision.caseNote);

    const again = await post(`${base}/v1/assessments/${v.assessmentId}/messages`, { text: 'hello' });
    assert.equal(again.status, 409);

    const events = (await (await fetch(`${base}/v1/assessments/${v.assessmentId}/events`)).json()) as any;
    assert.ok(events.events.some((e: any) => e.type === 'policy_decision'));
    const full = (await (await fetch(`${base}/v1/assessments/${v.assessmentId}`)).json()) as any;
    assert.ok(full.transcript.length >= 2);
  });
});

test('api: a routine payment is decided at once with no conversation', async () => {
  const quiet = scenarios.find((s) => s.id === 'legit-04-family-car')!;
  await withServer(undefined, async (base) => {
    const low = { ...body(quiet), payment: { ...quiet.payment, amount: 50 }, context: { ...quiet.session, newPayee: false, priorPaymentsToPayee: 4 } };
    const v = (await (await post(`${base}/v1/assessments`, low)).json()) as any;
    assert.equal(v.status, 'decided');
    assert.equal(v.decision.outcome, 'release');
    assert.equal(v.message, null);
  });
});

test('api: bad input and missing tokens get clear errors', async () => {
  assert.throws(() => parseAssessmentRequest({ payer: {}, payment: {}, context: {} }), (e: ApiError) => e.status === 400 && /payer\.id/.test(e.message));
  await withServer('secret-test-token', async (base) => {
    assert.equal((await post(`${base}/v1/assessments`, body())).status, 401);
    const ok = await post(`${base}/v1/assessments`, body(), { authorization: 'Bearer secret-test-token' });
    assert.equal(ok.status, 201);
    const bad = await post(`${base}/v1/assessments`, { ...body(), payment: { ...scam.payment, amount: -5 } }, { authorization: 'Bearer secret-test-token' });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as any).error.message, /amount/);
    const missing = await fetch(`${base}/v1/assessments/nope`, { headers: { authorization: 'Bearer secret-test-token' } });
    assert.equal(missing.status, 404);
  });
});
