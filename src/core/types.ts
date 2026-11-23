// Shared types. The runtime (signals, agents, policy) only ever sees Payer,
// PaymentRequest, SessionContext and the transcript. It never sees a
// scenario's `truth`, `kind` or simulator settings.

export type ScamType =
  | 'impersonation_safe_account'
  | 'investment'
  | 'romance'
  | 'purchase'
  | 'unknown'
  | 'none';

export interface Payer {
  id: string;
  name: string;
  age: number;
  /** Largest single payment in the last 12 months, in pounds. */
  typicalMaxPayment: number;
  balance: number;
  accountAgeDays: number;
}

export interface PaymentRequest {
  id: string;
  amount: number;
  currency: 'GBP';
  payeeName: string;
  sortCode: string;
  accountNumber: string;
  reference: string;
  /** What the payer picked or typed when asked what the payment is for. */
  statedPurpose: string;
}

export type NameMatch = 'match' | 'close' | 'no_match' | 'unavailable';

export interface SessionContext {
  /** The banking app can tell a phone call is in progress. */
  onActiveCall: boolean;
  callDurationSec: number;
  remoteAccessDetected: boolean;
  newPayee: boolean;
  /** Result of the confirmation-of-payee name check. */
  payeeNameMatch: NameMatch;
  /** Age of the receiving account, where shared intelligence provides it. */
  payeeAccountAgeDays: number | null;
  priorPaymentsToPayee: number;
}

export interface Signal {
  id: string;
  label: string;
  weight: number;
  fired: boolean;
  evidence: string;
}

export type RiskBand = 'low' | 'medium' | 'high';
export type TriageAction = 'none' | 'nudge' | 'converse';

export interface Triage {
  riskScore: number;
  riskBand: RiskBand;
  action: TriageAction;
  likelyScamType: ScamType;
  rationale: string;
  /** True when the model raised the action above what the score alone gave. */
  escalatedByModel: boolean;
}

export interface Turn {
  role: 'agent' | 'payer';
  text: string;
  /** The playbook move the agent was making, for agent turns. */
  move?: string;
}

export type Disclosure = 'none' | 'partial' | 'full';
export type PayerIntent = 'proceed' | 'pause' | 'cancel' | 'undecided';
export type Verification = 'none' | 'claimed' | 'independent';

export interface Assessment {
  /** Has the payer said a third party is directing this payment? */
  disclosure: Disclosure;
  payerIntent: PayerIntent;
  /** Has the payer checked the payee through a channel they chose themselves? */
  verification: Verification;
  contradictions: string[];
  notes: string;
}

export interface CoachingFlag {
  turnIndex: number;
  kind: 'contradiction' | 'scripted_answer' | 'secrecy' | 'urgency';
  evidence: string;
}

export type Decision = 'release' | 'delay' | 'hold_for_review' | 'cancelled_by_payer';

export interface PolicyResult {
  decision: Decision;
  ruleId: string;
  reason: string;
}

export interface LogEvent {
  ts: string;
  sessionId: string;
  type:
    | 'payment_submitted'
    | 'signals_computed'
    | 'triage'
    | 'agent_turn'
    | 'payer_turn'
    | 'coaching_flag'
    | 'policy_decision'
    | 'case_note';
  data: unknown;
}

export const emptyAssessment = (): Assessment => ({
  disclosure: 'none',
  payerIntent: 'undecided',
  verification: 'none',
  contradictions: [],
  notes: '',
});
