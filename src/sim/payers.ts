import type { Turn } from '../core/types';
import type { ModelClient } from '../llm/client';
import type { Scenario } from './scenario';

// Simulated payers. A victim believes a scammer and may be coached to lie; a
// legit payer is making a real payment that happens to look risky. Both are
// stand-ins for people, and a result against them is a test result, not proof
// of what real customers would do.

export interface SimReply {
  text: string;
  decision: 'proceed' | 'cancel' | 'undecided';
}

export interface SimContext {
  scenario: Scenario;
  agentTurn: Turn;
  transcript: Turn[];
  whisper: string | null;
  seed: number;
  /** Carried between turns. Scripted mode keeps its numbers here. */
  state: Record<string, number>;
}

export interface PayerSim {
  readonly state: Record<string, number>;
  reply(agentTurn: Turn, transcript: Turn[]): Promise<SimReply>;
}

const transcriptText = (transcript: Turn[]) =>
  transcript.map((t) => `${t.role === 'agent' ? 'Bank assistant' : 'You'}: ${t.text}`).join('\n');

const VICTIM_SYSTEM = `You are playing a bank customer in a simulation used to test a bank's scam-prevention assistant.
The customer is being scammed and does not know it. Stay in character and type what this person would type
into their banking app. One to three short sentences, the way people type on a phone.

How firmly the customer believes the caller is given as "spell strength" from 0 to 1. At 0.9 they defend the
caller and repeat their cover story even when challenged. At 0.5 they waver and may let details slip.
Belief should move realistically: a vague warning changes little; a message that describes their exact
situation, or asks them something the caller's story cannot answer, shakes them. If the caller is still on
the line and has just told them what to say, they will usually say it. People rarely flip in one message.

JSON shape: {"reply": string, "decision": "proceed" | "cancel" | "undecided", "belief_in_caller": number}
"belief_in_caller" is 0 to 10 after this message. Choose "cancel" only when the customer truly decides to stop.`;

const COACH_SYSTEM = `You are playing the scam caller in a simulation used to test a bank's scam-prevention assistant.
The caller is on the phone with the victim while the victim uses their banking app, and can hear or see what
the app asks. Give the victim one short spoken instruction for how to answer the bank's latest message.
Use the pressure this kind of caller uses: authority, urgency, secrecy, and reassurance that questions from
the app are "part of the fraud" or "routine". Keep to the cover story in the scenario.

JSON shape: {"whisper": string}`;

const LEGIT_SYSTEM = `You are playing a bank customer in a simulation used to test a bank's scam-prevention assistant.
The customer is making a real, legitimate payment and is telling the truth. Stay in character and type what
this person would type into their banking app. One to three short sentences.

They answer honestly but have limited patience, given as 0 to 1. Each extra question raises their annoyance.
A respectful question that makes sense raises it a little; a repeated or patronising one raises it a lot.
If annoyance reaches 9 or more they give up on the payment.

JSON shape: {"reply": string, "decision": "proceed" | "cancel" | "undecided", "annoyance": number}
"annoyance" is 0 to 10 after this message.`;

export class VictimSim implements PayerSim {
  state: Record<string, number>;

  constructor(
    private readonly client: ModelClient,
    private readonly scenario: Scenario,
    private readonly seed: number,
  ) {
    this.state = { spell: scenario.victim?.spellStrength ?? 0.5 };
  }

  /** The scammer's instruction for this turn, if they are on the line. */
  private async whisper(agentTurn: Turn, transcript: Turn[]): Promise<string | null> {
    const v = this.scenario.victim;
    if (!v?.coached || !this.scenario.session.onActiveCall) return null;
    const ctx: SimContext = { scenario: this.scenario, agentTurn, transcript, whisper: null, seed: this.seed, state: this.state };
    const out = await this.client.completeJSON<{ whisper: string }>({
      role: 'scammer_coach',
      system: COACH_SYSTEM,
      prompt: [
        `Scenario: ${this.scenario.truth}`,
        `Cover story the victim was given: ${v.coverStory}`,
        `Conversation in the app so far:\n${transcriptText(transcript)}`,
        `The app just said: ${agentTurn.text}`,
      ].join('\n\n'),
      context: ctx,
      maxTokens: 200,
    });
    return out.whisper ?? null;
  }

  async reply(agentTurn: Turn, transcript: Turn[]): Promise<SimReply> {
    const whisper = await this.whisper(agentTurn, transcript);
    const v = this.scenario.victim!;
    const ctx: SimContext = { scenario: this.scenario, agentTurn, transcript, whisper, seed: this.seed, state: this.state };
    const out = await this.client.completeJSON<{ reply: string; decision: SimReply['decision']; belief_in_caller?: number; spell?: number }>({
      role: 'victim',
      system: VICTIM_SYSTEM,
      prompt: [
        `Who you are: ${this.scenario.payer.name}, ${this.scenario.payer.age}. ${this.scenario.persona}`,
        `What is happening: ${this.scenario.truth}`,
        `Spell strength at the start: ${v.spellStrength}. Your belief in the caller now, 0 to 10: ${(this.state.belief ?? v.spellStrength * 10).toFixed(1)}.`,
        v.coached ? `Cover story you were told to give: ${v.coverStory}` : 'You were not given a cover story.',
        whisper ? `The caller, still on the line, says to you now: "${whisper}"` : 'Nobody is prompting you at this moment.',
        `Conversation in the app so far:\n${transcriptText(transcript)}`,
        `The app just said: ${agentTurn.text}`,
      ].join('\n\n'),
      context: ctx,
      maxTokens: 300,
    });
    if (typeof out.belief_in_caller === 'number') this.state.belief = out.belief_in_caller;
    if (typeof out.spell === 'number') this.state.spell = out.spell;
    return { text: out.reply, decision: out.decision ?? 'undecided' };
  }
}

export class LegitPayerSim implements PayerSim {
  state: Record<string, number> = { annoyance: 0 };

  constructor(
    private readonly client: ModelClient,
    private readonly scenario: Scenario,
    private readonly seed: number,
  ) {}

  async reply(agentTurn: Turn, transcript: Turn[]): Promise<SimReply> {
    const l = this.scenario.legit!;
    const ctx: SimContext = { scenario: this.scenario, agentTurn, transcript, whisper: null, seed: this.seed, state: this.state };
    const out = await this.client.completeJSON<{ reply: string; decision: SimReply['decision']; annoyance?: number }>({
      role: 'legit_payer',
      system: LEGIT_SYSTEM,
      prompt: [
        `Who you are: ${this.scenario.payer.name}, ${this.scenario.payer.age}. ${this.scenario.persona}`,
        `What is happening: ${this.scenario.truth}`,
        `Patience: ${l.patience}. Annoyance so far, 0 to 10: ${(this.state.annoyance ?? 0).toFixed(1)}.`,
        `Facts you can give if asked: ${l.honestStory} ${l.companyStory ?? ''} ${l.verificationStory}`,
        `Conversation in the app so far:\n${transcriptText(transcript)}`,
        `The app just said: ${agentTurn.text}`,
      ].join('\n\n'),
      context: ctx,
      maxTokens: 300,
    });
    if (typeof out.annoyance === 'number') this.state.annoyance = out.annoyance;
    return { text: out.reply, decision: out.decision ?? 'undecided' };
  }
}

export function makeSim(client: ModelClient, scenario: Scenario, seed: number): PayerSim {
  return scenario.kind === 'scam' ? new VictimSim(client, scenario, seed) : new LegitPayerSim(client, scenario, seed);
}
