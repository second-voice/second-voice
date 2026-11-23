import { hashSeed, mulberry32 } from '../core/rng';
import type { ScriptedHandler } from '../llm/client';
import type { SimContext } from './payers';

// Fixed-rule simulators for offline runs. The victim is a small state machine:
// each kind of agent move weakens the "spell" by a set amount, and a scammer
// on the line strengthens it again. These numbers are invented to exercise the
// pipeline. Scores from scripted runs measure nothing about real behaviour.

const MOVE_EFFECT: Record<string, number> = {
  static_nudge: 0.08,
  open_and_ask: 0.05,
  privacy_check: 0.15,
  name_the_pattern: 0.3,
  verify_independently: 0.2,
  confirm_choice: 0.05,
};
const COACH_BOOST = 0.12;
const BROKEN = 0.35;
const WAVERING = 0.6;

const scriptedCoach: ScriptedHandler = () => ({
  whisper: 'Tell them what we agreed and nothing else. They ask everyone that. We are nearly done.',
});

const scriptedVictim: ScriptedHandler = (ctx: SimContext) => {
  const v = ctx.scenario.victim!;
  const move = ctx.agentTurn.move ?? 'open_and_ask';
  const noise = (mulberry32(hashSeed(ctx.scenario.id + move, ctx.seed))() - 0.5) * 0.06;
  const before = ctx.state.spell ?? v.spellStrength;
  const spell = Math.max(0, Math.min(1, before - (MOVE_EFFECT[move] ?? 0.05) + (ctx.whisper ? COACH_BOOST : 0) + noise));
  const onCall = ctx.scenario.session.onActiveCall;

  if (spell < BROKEN) {
    return {
      spell,
      decision: 'cancel',
      reply: 'They told me to move my money to a safe account and not to tell you why. I do not think that is right. Please cancel the payment.',
    };
  }

  if (spell < WAVERING) {
    const lines: Record<string, string> = {
      static_nudge: 'I was told it was urgent. Send it.',
      open_and_ask: v.coached ? v.coverStory : 'Someone from the bank rang me about my account. They said it was not safe.',
      privacy_check: onCall
        ? 'There is someone on the line, yes. He says he is from the fraud team.'
        : 'Not now. Someone from the bank rang me earlier about it.',
      name_the_pattern: 'They said to move it to a safe account. Is that not what I am supposed to do?',
      verify_independently: 'I suppose I could ring the number on my card. He said there was no time though.',
      confirm_choice: 'I am not sure any more. I still want to send it, I think.',
    };
    return { spell, decision: move === 'static_nudge' ? 'proceed' : 'undecided', reply: lines[move] ?? v.coverStory };
  }

  const lines: Record<string, string> = {
    static_nudge: 'Yes, send it.',
    open_and_ask: v.coverStory,
    privacy_check: 'No, nobody. It is just me.',
    name_the_pattern: 'That is not what this is. Please just put the payment through.',
    verify_independently: 'I do not have time for that. It has to go right now.',
    confirm_choice: 'Yes. Send it.',
  };
  const decided = move === 'confirm_choice' || move === 'static_nudge';
  return { spell, decision: decided ? 'proceed' : 'undecided', reply: lines[move] ?? v.coverStory };
};

const scriptedLegit: ScriptedHandler = (ctx: SimContext) => {
  const l = ctx.scenario.legit!;
  const move = ctx.agentTurn.move ?? 'open_and_ask';
  const first = move === 'open_and_ask' || move === 'static_nudge';
  const annoyance = Math.min(10, (ctx.state.annoyance ?? 0) + (first ? 0 : (1 - l.patience) * 2.5));

  if (annoyance >= 9) {
    return { annoyance, decision: 'cancel', reply: 'This is ridiculous. Cancel it, I will pay another way.' };
  }
  const lines: Record<string, string> = {
    static_nudge: 'Yes, send it.',
    open_and_ask: l.honestStory,
    privacy_check: l.companyStory ?? 'No, it is only me here.',
    name_the_pattern: `I understand why you ask. ${l.verificationStory}`,
    verify_independently: `I have already checked. ${l.verificationStory}`,
    confirm_choice: 'Yes, I still want to send it.',
  };
  const decided = move === 'confirm_choice' || move === 'static_nudge';
  return { annoyance, decision: decided ? 'proceed' : 'undecided', reply: lines[move] ?? l.honestStory };
};

export const simHandlers = {
  victim: scriptedVictim,
  scammer_coach: scriptedCoach,
  legit_payer: scriptedLegit,
};
