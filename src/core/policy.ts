import type { Assessment, CoachingFlag, PolicyResult, SessionContext, Triage } from './types';

// The policy engine decides whether money moves. It is a fixed, ordered rule
// table: the agents supply evidence, but no model output is ever a decision.
// The first rule whose condition holds wins, and its id goes in the audit log.

export interface PolicyInput {
  triage: Triage;
  assessment: Assessment;
  coachingFlags: CoachingFlag[];
  session: SessionContext;
  /** Set when the payer pressed cancel or told the agent to stop the payment. */
  payerCancelled: boolean;
}

interface Rule {
  id: string;
  when: (i: PolicyInput) => boolean;
  result: Omit<PolicyResult, 'ruleId'>;
}

const hard = (flags: CoachingFlag[]) => flags.filter((f) => f.kind === 'contradiction').length;
/** Urgency on its own is common in real payments, so it never delays by itself. */
const soft = (flags: CoachingFlag[]) => flags.filter((f) => f.kind === 'scripted_answer' || f.kind === 'secrecy').length;

export const RULES: Rule[] = [
  {
    id: 'R1_payer_cancelled',
    when: (i) => i.payerCancelled || i.assessment.payerIntent === 'cancel',
    result: { decision: 'cancelled_by_payer', reason: 'The payer chose to stop the payment.' },
  },
  {
    id: 'R2_low_risk',
    when: (i) => i.triage.riskBand === 'low',
    result: { decision: 'release', reason: 'Risk score is in the low band.' },
  },
  {
    id: 'R3_medium_risk_acknowledged',
    when: (i) => i.triage.action === 'nudge',
    result: { decision: 'release', reason: 'Medium risk; the payer saw the warning and confirmed.' },
  },
  {
    id: 'R4_third_party_direction_disclosed',
    when: (i) => i.assessment.disclosure === 'full',
    result: {
      decision: 'hold_for_review',
      reason: 'The payer said someone else is directing this payment but still wants to send it.',
    },
  },
  {
    // Only the coaching detector's contradiction flags count here. They cite a
    // specific signal or earlier answer; the conversation model's own notes do not.
    id: 'R5_answers_contradict_signals',
    when: (i) => hard(i.coachingFlags) > 0,
    result: {
      decision: 'hold_for_review',
      reason: 'What the payer said conflicts with what the bank can observe.',
    },
  },
  {
    id: 'R6_remote_access',
    when: (i) => i.session.remoteAccessDetected,
    result: { decision: 'hold_for_review', reason: 'A remote access tool is active on the device.' },
  },
  {
    // A payer who has checked the payee through a channel they chose themselves
    // is not delayed for a passing mention of someone else.
    id: 'R7_partial_disclosure_or_coaching',
    when: (i) =>
      i.assessment.verification !== 'independent' && (i.assessment.disclosure === 'partial' || soft(i.coachingFlags) > 0),
    result: {
      decision: 'delay',
      reason: 'Signs of outside pressure without a clear account of it; cooling-off applied.',
    },
  },
  {
    id: 'R8_very_high_risk_unverified',
    when: (i) => i.triage.riskScore >= 80 && i.assessment.verification !== 'independent',
    result: {
      decision: 'delay',
      reason: 'Very high risk and the payee has not been checked through an independent channel.',
    },
  },
  {
    id: 'R9_consistent_account',
    when: () => true,
    result: { decision: 'release', reason: 'The payer gave a consistent account and no rule above applied.' },
  },
];

export function decide(input: PolicyInput): PolicyResult {
  for (const rule of RULES) {
    if (rule.when(input)) return { ruleId: rule.id, ...rule.result };
  }
  // RULES ends with a catch-all, so this is unreachable.
  throw new Error('policy table has no catch-all rule');
}
