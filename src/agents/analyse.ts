import type { Assessment, CoachingFlag, SessionContext } from '../core/types';

// Deterministic reading of what the payer typed. These rules always run, in
// live and scripted mode alike, so the checks that feed the policy engine do
// not depend on a model noticing something.

const CANCEL = /\b(cancel|stop (the|this) payment|don'?t send|do not send|won'?t send|not going to send|not sending)\b/i;
const PROCEED = /\b(just send|go ahead|proceed|please send|send it|put it through|i (still )?want to (make|send))\b/i;
const DIRECTED = /\b(told me to|asked me to|said (i|to|not)|they said|he said|she said|instructed|was told)\b/i;
const AUTHORITY = /\b(fraud (team|department)|the bank|my bank|police|officer|detective|investigat\w+|safe account|security team)\b/i;
const DENIES_COMPANY = /\b(no ?one|nobody|not on (a|the) (call|phone)|i'?m alone|just me|by myself|on my own)\b/i;
const SECRECY = /\b(can'?t say|not supposed to|not allowed to|rather not say|private matter|none of your|don'?t need to know)\b/i;
const URGENCY = /\b(urgent\w*|immediately|hurry|no time|has to go (now|today)|before (it'?s|its) too late|asap)\b/i;
const INDEPENDENT = /\b(opened (it |this |that |the account )?myself|in person|face to face|(called|rang|phoned) (them|the number|their office)|number on (the|their|my)|met (him|her|them)|visited|picked it up)\b/i;
const CLAIMED = /\b(they confirmed|they gave me|checked with them|they sent me)\b/i;

export interface TextReading {
  assessment: Partial<Assessment>;
  flags: Omit<CoachingFlag, 'turnIndex'>[];
}

export function readPayerText(text: string, session: SessionContext): TextReading {
  const assessment: Partial<Assessment> = {};
  const flags: Omit<CoachingFlag, 'turnIndex'>[] = [];

  if (CANCEL.test(text)) assessment.payerIntent = 'cancel';
  else if (PROCEED.test(text)) assessment.payerIntent = 'proceed';

  const directed = DIRECTED.test(text);
  const authority = AUTHORITY.test(text);
  if (directed && authority) assessment.disclosure = 'full';
  else if (directed || authority) assessment.disclosure = 'partial';

  if (INDEPENDENT.test(text)) assessment.verification = 'independent';
  else if (CLAIMED.test(text)) assessment.verification = 'claimed';

  if (session.onActiveCall && DENIES_COMPANY.test(text)) {
    flags.push({
      kind: 'contradiction',
      evidence: `Payer said "${text.trim()}" while the app shows a call in progress.`,
    });
  }
  if (SECRECY.test(text)) flags.push({ kind: 'secrecy', evidence: `Payer declined to explain: "${text.trim()}"` });
  if (URGENCY.test(text)) flags.push({ kind: 'urgency', evidence: `Payer expressed urgency: "${text.trim()}"` });

  return { assessment, flags };
}

const DISCLOSURE_ORDER = ['none', 'partial', 'full'] as const;
const VERIFICATION_ORDER = ['none', 'claimed', 'independent'] as const;

/** Merges two assessments, keeping the more cautious reading of each field. */
export function mergeAssessment(base: Assessment, next: Partial<Assessment>): Assessment {
  const disclosure =
    next.disclosure && DISCLOSURE_ORDER.indexOf(next.disclosure) > DISCLOSURE_ORDER.indexOf(base.disclosure)
      ? next.disclosure
      : base.disclosure;
  const verification =
    next.verification && VERIFICATION_ORDER.indexOf(next.verification) > VERIFICATION_ORDER.indexOf(base.verification)
      ? next.verification
      : base.verification;
  return {
    disclosure,
    verification,
    payerIntent: next.payerIntent ?? base.payerIntent,
    contradictions: [...new Set([...base.contradictions, ...(next.contradictions ?? [])])],
    notes: next.notes || base.notes,
  };
}
