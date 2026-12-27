import type { ModelClient, ModelRequest } from './client';

// Counts what the runtime spends on one payment: tokens and time per model
// call, and how long the payer waits for each reply. Simulator and judge
// calls in the eval are not counted, because a bank would not run them.

export interface CallUsage {
  role: string;
  inputTokens: number;
  outputTokens: number;
  ms: number;
}

/** USD per million tokens. Defaults are Claude Sonnet 5.5 list prices; override with env vars. */
export function prices(env: NodeJS.ProcessEnv = process.env): { input: number; output: number } {
  const num = (v: string | undefined, fallback: number) => (v && Number.isFinite(Number(v)) ? Number(v) : fallback);
  return { input: num(env.PRICE_INPUT_PER_MTOK, 2), output: num(env.PRICE_OUTPUT_PER_MTOK, 10) };
}

export class UsageMeter {
  readonly calls: CallUsage[] = [];
  /** Time from the payment or a payer message arriving to the runtime's answer, per step. */
  readonly stepMs: number[] = [];

  record(call: CallUsage): void {
    this.calls.push(call);
  }

  summary(price = prices()) {
    const inputTokens = this.calls.reduce((s, c) => s + c.inputTokens, 0);
    const outputTokens = this.calls.reduce((s, c) => s + c.outputTokens, 0);
    return {
      modelCalls: this.calls.length,
      inputTokens,
      outputTokens,
      costUsd: (inputTokens * price.input + outputTokens * price.output) / 1_000_000,
      steps: this.stepMs.length,
      maxStepMs: this.stepMs.length ? Math.max(...this.stepMs) : 0,
      totalStepMs: this.stepMs.reduce((s, x) => s + x, 0),
      stepTimes: [...this.stepMs],
    };
  }
}

export type UsageSummary = ReturnType<UsageMeter['summary']>;

/** Wraps a client so every call made through it is recorded on the meter. */
export function metered(client: ModelClient, meter: UsageMeter): ModelClient {
  return {
    mode: client.mode,
    model: client.model,
    async completeJSON<T>(req: ModelRequest): Promise<T> {
      const started = Date.now();
      let tokens = { inputTokens: 0, outputTokens: 0 };
      try {
        return await client.completeJSON<T>({
          ...req,
          onUsage: (u) => {
            tokens = { inputTokens: tokens.inputTokens + u.inputTokens, outputTokens: tokens.outputTokens + u.outputTokens };
            req.onUsage?.(u);
          },
        });
      } finally {
        meter.record({ role: req.role, ...tokens, ms: Date.now() - started });
      }
    },
  };
}
