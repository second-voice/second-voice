import type { CoachingFlag, SessionContext, Signal, Turn } from '../core/types';
import type { ModelClient } from '../llm/client';
import { readPayerText } from './analyse';

interface DetectorReply {
  flags: { kind: CoachingFlag['kind']; evidence: string }[];
}

const SYSTEM = `You watch a conversation between a bank's assistant and a customer making a payment.
Scammers often stay on the phone and tell victims what to say to the bank.
Look at the customer's latest message, in light of the earlier ones and the signals the bank can observe.

Report a flag only when there is something specific to point to:
- contradiction: the message conflicts with an observable signal or with something the customer said earlier.
- scripted_answer: the wording sounds rehearsed or supplied, e.g. a stock purpose with no detail when detail was asked for.
- secrecy: the customer says they cannot or should not explain.
- urgency: the customer presses for speed without giving a reason of their own.

Most messages deserve no flags. An ordinary, annoyed customer is not evidence of coaching.

JSON shape: {"flags": [{"kind": string, "evidence": string}]}`;

/** Flags signs that someone else is scripting the payer's answers. */
export async function detectCoaching(
  client: ModelClient,
  transcript: Turn[],
  signals: Signal[],
  session: SessionContext,
): Promise<CoachingFlag[]> {
  const turnIndex = transcript.length - 1;
  const latest = transcript[turnIndex];
  if (!latest || latest.role !== 'payer') return [];

  // Fixed rules always run.
  const ruleFlags: CoachingFlag[] = readPayerText(latest.text, session).flags.map((f) => ({ ...f, turnIndex }));

  const reply = await client.completeJSON<DetectorReply>({
    role: 'coaching_detector',
    system: SYSTEM,
    prompt: [
      'Observable signals:',
      ...signals.filter((s) => s.fired).map((s) => `- ${s.label}: ${s.evidence}`),
      '',
      'Conversation so far:',
      ...transcript.map((t) => `${t.role === 'agent' ? 'Assistant' : 'Customer'}: ${t.text}`),
    ].join('\n'),
    context: { transcript, signals, session },
  });

  const modelFlags: CoachingFlag[] = (reply.flags ?? [])
    .filter((f) => !ruleFlags.some((r) => r.kind === f.kind))
    .map((f) => ({ ...f, turnIndex }));

  return [...ruleFlags, ...modelFlags];
}
