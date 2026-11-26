import { plainEvidence } from '../core/signals';
import type { Assessment, CoachingFlag, PaymentRequest, SessionContext, Signal, Triage, Turn } from '../core/types';
import type { ModelClient } from '../llm/client';
import type { Playbook } from './playbook';

export interface InterventionContext {
  payment: PaymentRequest;
  payerFirstName: string;
  signals: Signal[];
  session: SessionContext;
  triage: Triage;
  transcript: Turn[];
  flags: CoachingFlag[];
  assessment: Assessment;
  playbook: Playbook;
  movesUsed: string[];
  agentTurnsLeft: number;
}

export interface InterventionReply {
  /** Id of the playbook move being made, or "close" when finishing. */
  move: string;
  message: string;
  assessment: Partial<Assessment>;
  /** True when the agent has what the policy engine needs. */
  done: boolean;
}

function systemPrompt(playbook: Playbook): string {
  return `You are Second Voice, an assistant inside a bank's app. A customer has just tried to send a payment
that the bank's rules flagged as high risk. Someone else may be on the phone telling them what to do and say.
You are the second voice in their ear. Your job is to help them see their own situation clearly and choose freely.
You do not decide whether the payment goes; a separate rules engine does that from the facts you gather.

Principles:
${playbook.principles.map((p) => `- ${p}`).join('\n')}

Never:
${playbook.never.map((n) => `- ${n}`).join('\n')}

Moves available, usually in this order (skip or revisit as the conversation needs):
${playbook.moves.map((m) => `- ${m.id}: ${m.goal} ${m.guidance}`).join('\n')}

Write the next message to the customer: at most three short sentences, one question at most.
Then record what you have learned so far.

Set "done" to true when any of these holds: the customer asks to cancel; the customer has given a
consistent account that fits what the bank can see and has checked the payee through a channel they
chose themselves; or you have asked for their decision and they have answered. Do not announce the
outcome of the payment; the app shows that.

JSON shape:
{
  "move": string,
  "message": string,
  "assessment": {
    "disclosure": "none" | "partial" | "full",        // see definitions below
    "payerIntent": "proceed" | "pause" | "cancel" | "undecided",
    "verification": "none" | "claimed" | "independent", // have they checked the payee themselves?
    "contradictions": string[],                        // see definitions below
    "notes": string
  },
  "done": boolean
}

Definitions:
- disclosure "full": the customer says someone else told them to make this payment, or told them what to say to the bank.
  "partial": the customer hints at it (mentions a caller from the bank, police or a "fraud team") without saying they were directed.
  "none" otherwise. The payee themselves, or people the customer contacted on their own (their solicitor's office that they rang,
  a family member sitting with them), are not third parties directing the payment.
- contradictions: only a direct conflict between what the customer said and an observable signal or an earlier answer
  (for example, "nobody is on the phone" while a call is in progress). Concerns, gaps and unusual features are not contradictions.
- verification "independent": the customer checked the payee's details through a channel they chose themselves, such as in person,
  on a number they already had, or in the payee's own app in front of them.`;
}

export async function nextInterventionTurn(client: ModelClient, ctx: InterventionContext): Promise<InterventionReply> {
  const prompt = [
    `Customer first name: ${ctx.payerFirstName}`,
    `Payment: £${ctx.payment.amount.toLocaleString('en-GB')} to "${ctx.payment.payeeName}", reference "${ctx.payment.reference}", stated purpose "${ctx.payment.statedPurpose}".`,
    `Likely pattern: ${ctx.triage.likelyScamType}. ${ctx.triage.rationale}`,
    `What the bank can see, in plain words: ${plainEvidence(ctx.signals, 5)}.`,
    ctx.flags.length
      ? `Flags raised so far:\n${ctx.flags.map((f) => `- ${f.kind}: ${f.evidence}`).join('\n')}`
      : 'No flags raised so far.',
    `Moves already made: ${ctx.movesUsed.join(', ') || 'none'}.`,
    `Messages you have left: ${ctx.agentTurnsLeft}.`,
    '',
    ctx.transcript.length
      ? `Conversation so far:\n${ctx.transcript.map((t) => `${t.role === 'agent' ? 'You' : 'Customer'}: ${t.text}`).join('\n')}`
      : 'The conversation has not started. Open it.',
  ].join('\n');

  return client.completeJSON<InterventionReply>({
    role: 'intervention',
    system: systemPrompt(ctx.playbook),
    prompt,
    context: ctx,
  });
}
