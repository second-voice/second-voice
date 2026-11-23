import { plainEvidence } from '../core/signals';
import type { PaymentRequest, ScamType, Signal } from '../core/types';
import type { ScriptedHandler } from '../llm/client';
import type { CaseNoteInput } from './caseNote';
import type { InterventionContext, InterventionReply } from './intervention';

// Fixed-rule stand-ins for the runtime agents, used when no model key is set.
// They follow the playbook in order and read the payer's text with the rules
// in analyse.ts. They are for plumbing tests and the offline demo only.

const fired = (signals: Signal[], id: string) => signals.some((s) => s.id === id && s.fired);

const scriptedTriage: ScriptedHandler = (ctx: { payment: PaymentRequest; signals: Signal[] }) => {
  let likelyScamType: ScamType = 'unknown';
  const safeAccountPattern =
    fired(ctx.signals, 'safe_account_language') ||
    fired(ctx.signals, 'remote_access') ||
    (fired(ctx.signals, 'active_call') && (fired(ctx.signals, 'balance_drain') || fired(ctx.signals, 'amount_vs_history')));
  if (safeAccountPattern) likelyScamType = 'impersonation_safe_account';
  if (!ctx.signals.some((s) => s.fired)) likelyScamType = 'none';
  return {
    likelyScamType,
    rationale:
      likelyScamType === 'impersonation_safe_account'
        ? 'A large payment to a new account while on a call matches the safe-account impersonation pattern.'
        : likelyScamType === 'none'
          ? 'No risk signals fired.'
          : 'Some risk signals fired but they do not point to one scam type.',
    escalate: false,
  };
};

const scriptedIntervention: ScriptedHandler = (ctx: InterventionContext): InterventionReply => {
  const fill = (line: string) =>
    line
      .replaceAll('{name}', ctx.payerFirstName)
      .replaceAll('{amount}', ctx.payment.amount.toLocaleString('en-GB'))
      .replaceAll('{evidence}', plainEvidence(ctx.signals));

  if (ctx.assessment.payerIntent === 'cancel') {
    return { move: 'close', message: 'Of course. I will cancel it now.', assessment: {}, done: true };
  }

  const asked = (id: string) => ctx.movesUsed.includes(id);
  const consistent =
    asked('privacy_check') &&
    ctx.flags.length === 0 &&
    ctx.assessment.disclosure === 'none' &&
    ctx.assessment.verification === 'independent';
  if (consistent) {
    return { move: 'close', message: 'Thank you. That fits with what I can see.', assessment: {}, done: true };
  }

  const answeredChoice = asked('confirm_choice') && ctx.assessment.payerIntent !== 'undecided';
  const next = ctx.playbook.moves.find((m) => !asked(m.id));
  if (answeredChoice || !next || ctx.agentTurnsLeft <= 0) {
    return { move: 'close', message: 'Thank you for talking it through with me.', assessment: {}, done: true };
  }

  return { move: next.id, message: fill(next.scriptedLine), assessment: {}, done: false };
};

const scriptedCaseNote: ScriptedHandler = (input: CaseNoteInput) => {
  const said = input.transcript.filter((t) => t.role === 'payer').map((t) => `"${t.text}"`);
  return {
    note: [
      `Payment: £${input.payment.amount.toLocaleString('en-GB')} to ${input.payment.payeeName} (${input.payment.statedPurpose}).`,
      `Observed: ${plainEvidence(input.signals, 4)}.`,
      `Customer said: ${said.slice(0, 3).join(' / ') || 'nothing'}.`,
      `Does not add up: ${input.flags.map((f) => f.evidence).join(' ') || input.policy.reason}`,
      'Ask first: is anyone on the phone with you, and who first contacted whom?',
    ].join('\n'),
  };
};

export const runtimeHandlers = {
  triage: scriptedTriage,
  intervention: scriptedIntervention,
  coaching_detector: (() => ({ flags: [] })) as ScriptedHandler,
  case_note: scriptedCaseNote,
};
