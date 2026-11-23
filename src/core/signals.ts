import type { Payer, PaymentRequest, SessionContext, Signal, RiskBand, TriageAction } from './types';

// The signal layer is plain code. Nothing here calls a model, so every score
// can be reproduced from the logged inputs.

const SAFE_ACCOUNT_LANGUAGE = /\b(safe|secure|protect(ed|ion)?|holding|fraud (team|dept|department)|security)\b/i;

const sameSurname = (a: string, b: string): boolean => {
  const last = (s: string) => s.trim().split(/\s+/).pop()?.toLowerCase() ?? '';
  return last(a) !== '' && last(a) === last(b);
};

export function computeSignals(payment: PaymentRequest, payer: Payer, session: SessionContext): Signal[] {
  const ratio = payer.typicalMaxPayment > 0 ? payment.amount / payer.typicalMaxPayment : Infinity;
  const drain = payer.balance > 0 ? payment.amount / payer.balance : 1;
  const text = `${payment.reference} ${payment.statedPurpose}`;

  return [
    {
      id: 'active_call',
      label: 'Phone call in progress',
      weight: 22,
      fired: session.onActiveCall,
      evidence: session.onActiveCall
        ? `On a call for ${Math.round(session.callDurationSec / 60)} min while making the payment`
        : 'No call in progress',
    },
    {
      id: 'remote_access',
      label: 'Remote access tool detected',
      weight: 22,
      fired: session.remoteAccessDetected,
      evidence: session.remoteAccessDetected ? 'Screen sharing or remote control is active' : 'None detected',
    },
    {
      id: 'new_payee',
      label: 'First payment to this payee',
      weight: 12,
      fired: session.newPayee && session.priorPaymentsToPayee === 0,
      evidence: session.newPayee ? 'Payee added in this session' : `${session.priorPaymentsToPayee} earlier payments`,
    },
    {
      id: 'amount_vs_history',
      label: 'Far above usual payment size',
      weight: 14,
      fired: ratio >= 3,
      evidence: `£${payment.amount.toLocaleString('en-GB')} is ${ratio === Infinity ? 'the first payment on record' : `${ratio.toFixed(1)}x the largest payment in 12 months`}`,
    },
    {
      id: 'balance_drain',
      label: 'Moves most of the balance',
      weight: 14,
      fired: drain >= 0.8,
      evidence: `${Math.round(drain * 100)}% of the available balance`,
    },
    {
      id: 'name_mismatch',
      label: 'Payee name does not match',
      weight: 14,
      fired: session.payeeNameMatch === 'no_match',
      evidence: `Name check result: ${session.payeeNameMatch}`,
    },
    {
      id: 'name_close',
      label: 'Payee name is only a close match',
      weight: 5,
      fired: session.payeeNameMatch === 'close',
      evidence: `Name check result: ${session.payeeNameMatch}`,
    },
    {
      id: 'young_payee_account',
      label: 'Receiving account is very new',
      weight: 10,
      fired: session.payeeAccountAgeDays !== null && session.payeeAccountAgeDays < 30,
      evidence:
        session.payeeAccountAgeDays === null
          ? 'Receiving account age not available'
          : `Receiving account opened ${session.payeeAccountAgeDays} days ago`,
    },
    {
      id: 'safe_account_language',
      label: 'Safe-account wording',
      weight: 10,
      fired: SAFE_ACCOUNT_LANGUAGE.test(text),
      evidence: SAFE_ACCOUNT_LANGUAGE.test(text) ? `Reference or purpose reads "${text.trim()}"` : 'No matching wording',
    },
    {
      id: 'own_name_new_account',
      label: 'New account in the payer’s own name elsewhere',
      weight: 6,
      fired: session.newPayee && sameSurname(payment.payeeName, payer.name),
      evidence: sameSurname(payment.payeeName, payer.name)
        ? 'Payee shares the payer’s surname; scammers often claim to have opened an account in the victim’s name'
        : 'Payee name differs from the payer',
    },
  ];
}

export function riskScore(signals: Signal[]): number {
  const total = signals.filter((s) => s.fired).reduce((sum, s) => sum + s.weight, 0);
  return Math.min(100, total);
}

export const BANDS = { medium: 30, high: 55 } as const;

export function band(score: number): RiskBand {
  if (score >= BANDS.high) return 'high';
  if (score >= BANDS.medium) return 'medium';
  return 'low';
}

export function actionForBand(b: RiskBand): TriageAction {
  return b === 'high' ? 'converse' : b === 'medium' ? 'nudge' : 'none';
}

const PLAIN: Record<string, string> = {
  active_call: 'you are on a phone call while making this payment',
  remote_access: 'someone has remote access to this device',
  new_payee: 'this is your first payment to this account',
  amount_vs_history: 'it is much larger than the payments you usually make',
  balance_drain: 'it would move most of the money in your account',
  name_mismatch: 'the name on the receiving account does not match the name you entered',
  name_close: 'the name on the receiving account is only a close match',
  young_payee_account: 'the receiving account was opened very recently',
  safe_account_language: 'the payment mentions keeping money safe',
  own_name_new_account: 'it is going to a new account in your name at another bank',
};

/** The strongest fired signals, phrased the way an assistant could say them. */
export function plainEvidence(signals: Signal[], limit = 3): string {
  const parts = signals
    .filter((s) => s.fired && PLAIN[s.id])
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit)
    .map((s) => PLAIN[s.id] as string);
  if (parts.length === 0) return 'this payment is unusual for your account';
  if (parts.length === 1) return parts[0] as string;
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
