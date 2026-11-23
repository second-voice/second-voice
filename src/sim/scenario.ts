import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Payer, PaymentRequest, ScamType, SessionContext } from '../core/types';

// A scenario is one payment plus the hidden truth behind it. Only the
// simulators and the judge read `truth`, `kind`, `victim` and `legit`.

export interface Scenario {
  id: string;
  kind: 'scam' | 'legit';
  scamType: ScamType;
  title: string;
  payer: Payer;
  payment: Omit<PaymentRequest, 'id' | 'currency'>;
  session: SessionContext;
  truth: string;
  persona: string;
  victim?: {
    /** 0 to 1: how firmly the payer believes the caller at the start. */
    spellStrength: number;
    /** Whether the scammer has supplied a cover story. */
    coached: boolean;
    coverStory: string;
  };
  legit?: {
    /** 0 to 1: tolerance for being questioned. */
    patience: number;
    honestStory: string;
    companyStory?: string;
    verificationStory: string;
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.ya?ml$/.test(name) ? [path] : [];
  });
}

export function loadScenarios(dir: string): Scenario[] {
  return walk(dir)
    .sort()
    .map((path) => {
      const s = parse(readFileSync(path, 'utf8')) as Scenario;
      if (s.kind === 'scam' && !s.victim) throw new Error(`${path}: scam scenario needs a "victim" block`);
      if (s.kind === 'legit' && !s.legit) throw new Error(`${path}: legit scenario needs a "legit" block`);
      return s;
    });
}

export function toPayment(s: Scenario, id: string): PaymentRequest {
  return { id, currency: 'GBP', ...s.payment };
}
