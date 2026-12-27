import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventLog } from '../core/eventlog';
import { PaymentSession, type StepResult } from '../core/session';
import type { PaymentRequest } from '../core/types';
import { makeClient } from '../llm/factory';
import { createV1 } from '../api/v1';
import { loadScenarios, type Scenario } from '../sim/scenario';

// Mock bank app. Serves the payment screen in /web and a small JSON API. The
// conversation opens inside the payment flow, which is where a bank would
// deploy it. Scenario presets fill the form; their hidden truth is never sent
// to the browser's payer view or to the runtime.

const root = fileURLToPath(new URL('../..', import.meta.url));
const webDir = join(root, 'web');
const client = makeClient();
const log = new EventLog(join(root, 'data', 'events.jsonl'));
// Scam presets first, so the demo opens on one.
const scenarios = loadScenarios(join(root, 'scenarios')).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'scam' ? -1 : 1));
const sessions = new Map<string, PaymentSession>();
const v1 = createV1({ client, log, token: process.env.SECOND_VOICE_API_TOKEN?.trim() || undefined });

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return (raw ? JSON.parse(raw) : {}) as T;
}

const preset = (s: Scenario) => ({
  id: s.id,
  title: s.title,
  kind: s.kind,
  payer: { name: s.payer.name, balance: s.payer.balance },
  payment: s.payment,
  // Shown in the demo's "what is really happening" panel, not to the runtime.
  truth: s.truth.trim(),
  suggestedReplies:
    s.kind === 'scam'
      ? [s.victim!.coverStory, 'No, nobody. It is just me.', 'Please just send it.']
      : [s.legit!.honestStory, s.legit!.companyStory ?? 'No, it is only me here.', s.legit!.verificationStory],
});

function view(session: PaymentSession, step: StepResult) {
  return {
    sessionId: session.id,
    signals: session.signals,
    triage: session.triage,
    transcript: session.transcript,
    flags: session.flags,
    assessment: session.assessment,
    agentTurn: step.agentTurn ?? null,
    outcome: step.outcome ?? null,
  };
}

async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (req.method === 'GET' && path === '/api/meta') {
    return send(res, 200, { mode: client.mode, model: client.model, presets: scenarios.map(preset) });
  }

  if (req.method === 'POST' && path === '/api/payment') {
    const body = await readBody<{ presetId: string; payment?: Partial<PaymentRequest> }>(req);
    const scenario = scenarios.find((s) => s.id === body.presetId);
    if (!scenario) return send(res, 404, { error: `Unknown preset "${body.presetId}".` });
    const id = randomUUID();
    const payment: PaymentRequest = { id, currency: 'GBP', ...scenario.payment, ...body.payment };
    payment.amount = Number(payment.amount);
    if (!Number.isFinite(payment.amount) || payment.amount <= 0) {
      return send(res, 400, { error: 'Enter an amount greater than zero.' });
    }
    const session = new PaymentSession(id, client, log, payment, scenario.payer, scenario.session);
    sessions.set(id, session);
    return send(res, 200, view(session, await session.start()));
  }

  const match = path.match(/^\/api\/session\/([\w-]+)\/(say|cancel|log)$/);
  if (match) {
    const session = sessions.get(match[1]!);
    if (!session) return send(res, 404, { error: 'That payment session has ended. Start the payment again.' });
    if (req.method === 'GET' && match[2] === 'log') return send(res, 200, log.forSession(session.id));
    if (req.method === 'POST' && match[2] === 'cancel') return send(res, 200, view(session, await session.payerCancels()));
    if (req.method === 'POST' && match[2] === 'say') {
      const { text } = await readBody<{ text: string }>(req);
      if (!text?.trim()) return send(res, 400, { error: 'Type a reply first.' });
      return send(res, 200, view(session, await session.payerSays(text.trim().slice(0, 600))));
    }
  }

  send(res, 404, { error: 'Not found.' });
}

function serveStatic(res: ServerResponse, path: string): void {
  const file = normalize(join(webDir, path === '/' ? 'index.html' : path));
  if (!file.startsWith(webDir)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const data = readFileSync(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (path.startsWith('/v1/')) {
    void v1.handle(req, res, path);
    return;
  }
  if (path.startsWith('/api/')) {
    api(req, res, path).catch((err: unknown) => {
      console.error(err);
      send(res, 500, { error: 'The assistant could not reply. Check the server log and try again.' });
    });
    return;
  }
  serveStatic(res, path);
});

const port = Number(process.env.PORT ?? 4310);
server.listen(port, () => {
  console.log(`Second Voice demo bank: http://localhost:${port}`);
  console.log(`Mode: ${client.mode} (${client.model})`);
  console.log(`Bank API: http://localhost:${port}/v1/assessments${process.env.SECOND_VOICE_API_TOKEN ? ' (token required)' : ''}`);
});
