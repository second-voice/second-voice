import { actionForBand, band, riskScore } from '../core/signals';
import type { PaymentRequest, ScamType, Signal, Triage } from '../core/types';
import type { ModelClient } from '../llm/client';

interface TriageReply {
  likelyScamType: ScamType;
  rationale: string;
  escalate: boolean;
}

const SYSTEM = `You are the triage step in a bank's scam-prevention system for authorised push payments.
You are given the signals a rules engine computed for one outgoing payment.
Decide which scam type, if any, the pattern most resembles, and explain why in one or two plain sentences.

Scam types: impersonation_safe_account, investment, romance, purchase, unknown, none.

You may set "escalate" to true if the pattern looks worse than the score suggests.
You cannot lower the level of caution; that is fixed by the score.

JSON shape: {"likelyScamType": string, "rationale": string, "escalate": boolean}`;

export async function triage(client: ModelClient, payment: PaymentRequest, signals: Signal[]): Promise<Triage> {
  const score = riskScore(signals);
  const riskBand = band(score);
  const fired = signals.filter((s) => s.fired);

  const reply = await client.completeJSON<TriageReply>({
    role: 'triage',
    system: SYSTEM,
    prompt: [
      `Payment: £${payment.amount} to "${payment.payeeName}", reference "${payment.reference}", stated purpose "${payment.statedPurpose}".`,
      `Risk score: ${score}/100 (${riskBand}).`,
      'Signals that fired:',
      ...fired.map((s) => `- ${s.label}: ${s.evidence}`),
    ].join('\n'),
    context: { payment, signals, score },
  });

  // The model can raise caution by one step, never lower it.
  let action = actionForBand(riskBand);
  let escalatedByModel = false;
  if (reply.escalate && action !== 'converse') {
    action = action === 'none' ? 'nudge' : 'converse';
    escalatedByModel = true;
  }

  return {
    riskScore: score,
    riskBand,
    action,
    likelyScamType: reply.likelyScamType ?? 'unknown',
    rationale: reply.rationale ?? '',
    escalatedByModel,
  };
}
