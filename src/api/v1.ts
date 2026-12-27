import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { EventLog } from '../core/eventlog';
import { PaymentSession, type StepResult } from '../core/session';
import type { NameMatch, Payer, PaymentRequest, SessionContext } from '../core/types';
import type { ModelClient } from '../llm/client';

// The interface a bank's payment service would call. The bank sends what it
// already knows about the payer, the payment and the device; Second Voice
// returns either a decision or the next message to show in the app. Nothing
// here trusts the model to decide: the decision always comes from the rule
// table, and every response names the rule.
//
// Spec: docs/openapi.yaml

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// --- validation -------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function field<T>(o: Obj, path: string, key: string, check: (v: unknown) => v is T, expected: string, fallback?: T): T {
  const v = o[key];
  if (v === undefined && fallback !== undefined) return fallback;
  if (!check(v)) throw new ApiError(400, 'invalid_request', `${path}.${key} must be ${expected}.`);
  return v;
}
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isPos = (v: unknown): v is number => isNum(v) && v > 0;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isNumOrNull = (v: unknown): v is number | null => v === null || isNum(v);
const NAME_MATCH = ['match', 'close', 'no_match', 'unavailable'] as const;
const isNameMatch = (v: unknown): v is NameMatch => typeof v === 'string' && (NAME_MATCH as readonly string[]).includes(v);

export function parseAssessmentRequest(body: unknown): { payer: Payer; payment: PaymentRequest; context: SessionContext } {
  if (!isObj(body)) throw new ApiError(400, 'invalid_request', 'Send a JSON object with payer, payment and context.');
  const p = body.payer, m = body.payment, c = body.context;
  if (!isObj(p)) throw new ApiError(400, 'invalid_request', 'payer must be an object.');
  if (!isObj(m)) throw new ApiError(400, 'invalid_request', 'payment must be an object.');
  if (!isObj(c)) throw new ApiError(400, 'invalid_request', 'context must be an object.');

  const payer: Payer = {
    id: field(p, 'payer', 'id', isStr, 'a non-empty string'),
    name: field(p, 'payer', 'name', isStr, 'a non-empty string'),
    age: field(p, 'payer', 'age', isNum, 'a number'),
    typicalMaxPayment: field(p, 'payer', 'typicalMaxPayment', isNum, 'a number (largest payment in 12 months)'),
    balance: field(p, 'payer', 'balance', isNum, 'a number'),
    accountAgeDays: field(p, 'payer', 'accountAgeDays', isNum, 'a number'),
  };
  const currency = field(m, 'payment', 'currency', (v): v is 'GBP' => v === 'GBP', '"GBP" (the only currency in version 0.1)', 'GBP');
  const payment: PaymentRequest = {
    id: field(m, 'payment', 'id', isStr, 'a non-empty string', randomUUID()),
    amount: field(m, 'payment', 'amount', isPos, 'a number greater than zero'),
    currency,
    payeeName: field(m, 'payment', 'payeeName', isStr, 'a non-empty string'),
    sortCode: field(m, 'payment', 'sortCode', isStr, 'a non-empty string'),
    accountNumber: field(m, 'payment', 'accountNumber', isStr, 'a non-empty string'),
    reference: typeof m.reference === 'string' ? m.reference : '',
    statedPurpose: typeof m.statedPurpose === 'string' ? m.statedPurpose : '',
  };
  const context: SessionContext = {
    onActiveCall: field(c, 'context', 'onActiveCall', isBool, 'true or false'),
    callDurationSec: field(c, 'context', 'callDurationSec', isNum, 'a number', 0),
    remoteAccessDetected: field(c, 'context', 'remoteAccessDetected', isBool, 'true or false'),
    newPayee: field(c, 'context', 'newPayee', isBool, 'true or false'),
    payeeNameMatch: field(c, 'context', 'payeeNameMatch', isNameMatch, `one of ${NAME_MATCH.join(', ')}`),
    payeeAccountAgeDays: field(c, 'context', 'payeeAccountAgeDays', isNumOrNull, 'a number or null', null),
    priorPaymentsToPayee: field(c, 'context', 'priorPaymentsToPayee', isNum, 'a number', 0),
  };
  return { payer, payment, context };
}

// --- responses ----------------------------------------------------------------

export type Status = 'decided' | 'awaiting_payer' | 'awaiting_confirmation';

export function view(session: PaymentSession, step: StepResult, withTranscript = false) {
  const outcome = session.outcome;
  const status: Status = outcome ? 'decided' : session.triage.action === 'nudge' ? 'awaiting_confirmation' : 'awaiting_payer';
  const usage = session.usage.summary();
  return {
    assessmentId: session.id,
    paymentId: session.payment.id,
    status,
    risk: {
      score: session.triage.riskScore,
      band: session.triage.riskBand,
      likelyScamType: session.triage.likelyScamType,
      signals: session.signals.filter((s) => s.fired).map((s) => ({ id: s.id, label: s.label, weight: s.weight, evidence: s.evidence })),
    },
    // The text to show the payer next, when the conversation continues.
    message: !outcome && step.agentTurn ? { text: step.agentTurn.text } : null,
    decision: outcome
      ? {
          outcome: outcome.policy.decision,
          rule: outcome.policy.ruleId,
          reason: outcome.policy.reason,
          messageForPayer: outcome.message,
          caseNote: outcome.caseNote ?? null,
        }
      : null,
    flags: session.flags.map((f) => ({ kind: f.kind, evidence: f.evidence })),
    usage: {
      modelCalls: usage.modelCalls,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: Number(usage.costUsd.toFixed(6)),
      lastStepMs: session.usage.stepMs.at(-1) ?? 0,
    },
    ...(withTranscript ? { transcript: session.transcript.map((t) => ({ role: t.role === 'agent' ? 'assistant' : 'payer', text: t.text })) } : {}),
  };
}

// --- routing ------------------------------------------------------------------

export interface V1Options {
  client: ModelClient;
  log: EventLog;
  /** When set, every request must carry `Authorization: Bearer <token>`. */
  token?: string;
}

export function createV1(options: V1Options) {
  const sessions = new Map<string, PaymentSession>();

  async function readJSON(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 64 * 1024) throw new ApiError(413, 'too_large', 'Request bodies are limited to 64 KB.');
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.');
    }
  }

  function find(id: string): PaymentSession {
    const s = sessions.get(id);
    if (!s) throw new ApiError(404, 'not_found', `No assessment with id ${id}.`);
    return s;
  }

  /** Handles a /v1 request. Returns false when the path is not part of the API. */
  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (!path.startsWith('/v1/')) return false;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    try {
      if (options.token && req.headers.authorization !== `Bearer ${options.token}`) {
        throw new ApiError(401, 'unauthorized', 'Send the API token as "Authorization: Bearer <token>".');
      }

      if (req.method === 'POST' && path === '/v1/assessments') {
        const { payer, payment, context } = parseAssessmentRequest(await readJSON(req));
        const id = randomUUID();
        const session = new PaymentSession(id, options.client, options.log, payment, payer, context);
        sessions.set(id, session);
        send(201, view(session, await session.start()));
        return true;
      }

      const m = path.match(/^\/v1\/assessments\/([\w-]+)(?:\/(messages|cancel|events))?$/);
      if (!m) throw new ApiError(404, 'not_found', `No route for ${req.method} ${path}.`);
      const session = find(m[1]!);
      const sub = m[2];

      if (req.method === 'GET' && !sub) return send(200, view(session, {}, true)), true;
      if (req.method === 'GET' && sub === 'events') return send(200, { events: options.log.forSession(session.id) }), true;
      if (req.method === 'POST' && sub === 'cancel') return send(200, view(session, await session.payerCancels())), true;
      if (req.method === 'POST' && sub === 'messages') {
        const body = await readJSON(req);
        const text = isObj(body) && typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) throw new ApiError(400, 'invalid_request', 'text must be the payer\u2019s message, a non-empty string.');
        if (session.outcome) throw new ApiError(409, 'already_decided', 'This payment already has a decision.');
        send(200, view(session, await session.payerSays(text.slice(0, 2000))));
        return true;
      }
      throw new ApiError(405, 'method_not_allowed', `${req.method} is not supported on ${path}.`);
    } catch (err) {
      if (err instanceof ApiError) send(err.status, { error: { code: err.code, message: err.message } });
      else {
        console.error(err);
        send(502, { error: { code: 'model_unavailable', message: 'The assistant could not reply. Retry the request, or fall back to your existing warning.' } });
      }
      return true;
    }
  }

  return { handle, sessions };
}
