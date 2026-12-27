import Anthropic from '@anthropic-ai/sdk';

export type AgentRole =
  | 'triage'
  | 'intervention'
  | 'coaching_detector'
  | 'case_note'
  | 'victim'
  | 'legit_payer'
  | 'judge';

export interface ModelRequest {
  role: AgentRole;
  system: string;
  prompt: string;
  /**
   * The structured inputs the prompt was built from. The live client ignores
   * this; the scripted client uses it so the pipeline can run without a model.
   */
  context: unknown;
  maxTokens?: number;
  /** Called once per API attempt with the tokens it used. */
  onUsage?: (usage: { inputTokens: number; outputTokens: number }) => void;
}

export interface ModelClient {
  readonly mode: 'live' | 'scripted';
  readonly model: string;
  completeJSON<T>(req: ModelRequest): Promise<T>;
}

/** The model declined to answer, or answered with no text. */
export class ModelRefusalError extends Error {
  constructor(
    readonly role: AgentRole,
    readonly stopReason: string | null,
  ) {
    super(`${role}: model returned no text (stop_reason: ${stopReason ?? 'none'})`);
  }
}

/** Pulls the first JSON object out of a model reply. */
export function extractJSON<T>(text: string): T {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error(`model reply had no JSON object: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1)) as T;
}

/** Generous on purpose: the model may reason before it writes, and only used tokens are billed. */
export const DEFAULT_MAX_TOKENS = 8000;

export class AnthropicClient implements ModelClient {
  readonly mode = 'live' as const;
  private readonly api: Anthropic;

  constructor(
    apiKey: string,
    readonly model: string,
  ) {
    this.api = new Anthropic({ apiKey });
  }

  async completeJSON<T>(req: ModelRequest): Promise<T> {
    let lastError: unknown;
    // One retry: a malformed JSON reply is usually fixed by asking again.
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.api.messages.create({
        model: this.model,
        max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        system: `${req.system}\n\nReply with one JSON object and nothing else.`,
        messages: [{ role: 'user', content: req.prompt }],
      });
      req.onUsage?.({ inputTokens: res.usage?.input_tokens ?? 0, outputTokens: res.usage?.output_tokens ?? 0 });
      const text = res.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
      // A refusal is not fixed by asking again, so do not retry it.
      const stopReason = res.stop_reason as string | null;
      if (stopReason === 'refusal' || (!text.trim() && stopReason !== 'max_tokens')) throw new ModelRefusalError(req.role, stopReason);
      if (stopReason === 'max_tokens') {
        lastError = new Error(`${req.role}: reply hit the ${req.maxTokens ?? DEFAULT_MAX_TOKENS}-token limit before finishing`);
        continue;
      }
      try {
        return extractJSON<T>(text);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }
}

export type ScriptedHandler = (context: any) => unknown;

/**
 * Runs the pipeline with fixed rules in place of a model. It exists to test
 * the plumbing and to let the demo start without an API key. Its outputs say
 * nothing about how a model or a person would behave.
 */
export class ScriptedClient implements ModelClient {
  readonly mode = 'scripted' as const;
  readonly model = 'scripted-stub';

  constructor(private readonly handlers: Partial<Record<AgentRole, ScriptedHandler>>) {}

  async completeJSON<T>(req: ModelRequest): Promise<T> {
    const handler = this.handlers[req.role];
    if (!handler) throw new Error(`no scripted handler for role "${req.role}"`);
    return handler(req.context) as T;
  }
}
