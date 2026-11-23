import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { ScamType } from '../core/types';

// A playbook tells the intervention agent how to run one kind of conversation.
// This repository ships a generic one. Playbooks tuned to a scam type are kept
// in a private directory (PLAYBOOK_DIR) so scammers cannot read them and coach
// victims against them.

export interface Move {
  id: string;
  goal: string;
  guidance: string;
  /** Line used in offline scripted mode. {name} and {amount} are filled in. */
  scriptedLine: string;
}

export interface Playbook {
  id: string;
  scamTypes: ScamType[];
  principles: string[];
  never: string[];
  moves: Move[];
}

const PUBLIC_DIR = fileURLToPath(new URL('../../playbooks', import.meta.url));

function readDir(dir: string): Playbook[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .map((f) => parse(readFileSync(join(dir, f), 'utf8')) as Playbook);
}

export function loadPlaybook(scamType: ScamType, privateDir = process.env.PLAYBOOK_DIR): Playbook {
  const candidates = [...(privateDir ? readDir(privateDir) : []), ...readDir(PUBLIC_DIR)];
  const specific = candidates.find((p) => p.scamTypes.includes(scamType));
  const generic = candidates.find((p) => p.id === 'generic');
  const chosen = specific ?? generic;
  if (!chosen) throw new Error(`no playbook found in ${PUBLIC_DIR}`);
  return chosen;
}
