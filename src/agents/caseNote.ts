import type { Assessment, CoachingFlag, PaymentRequest, PolicyResult, Signal, Turn } from '../core/types';
import type { ModelClient } from '../llm/client';

export interface CaseNoteInput {
  payment: PaymentRequest;
  signals: Signal[];
  transcript: Turn[];
  assessment: Assessment;
  flags: CoachingFlag[];
  policy: PolicyResult;
}

const SYSTEM = `Write a case note for a bank fraud analyst who is about to phone a customer.
Five short lines at most: what the payment is, what the bank observed, what the customer said,
what does not add up, and what to ask first. Facts only, no speculation presented as fact.

JSON shape: {"note": string}`;

/** Hand-off summary for the human who picks up a delayed or held payment. */
export async function writeCaseNote(client: ModelClient, input: CaseNoteInput): Promise<string> {
  const reply = await client.completeJSON<{ note: string }>({
    role: 'case_note',
    system: SYSTEM,
    prompt: [
      `Payment: £${input.payment.amount} to "${input.payment.payeeName}" (${input.payment.statedPurpose}).`,
      `Decision: ${input.policy.decision} by rule ${input.policy.ruleId}. ${input.policy.reason}`,
      'Signals:',
      ...input.signals.filter((s) => s.fired).map((s) => `- ${s.evidence}`),
      'Flags:',
      ...input.flags.map((f) => `- ${f.kind}: ${f.evidence}`),
      'Transcript:',
      ...input.transcript.map((t) => `${t.role === 'agent' ? 'Assistant' : 'Customer'}: ${t.text}`),
    ].join('\n'),
    context: input,
    maxTokens: 800,
  });
  return reply.note;
}
