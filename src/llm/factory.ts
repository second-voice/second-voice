import { runtimeHandlers } from '../agents/scripted';
import { scriptedJudge } from '../eval/judge';
import { simHandlers } from '../sim/scripted';
import { AnthropicClient, ScriptedClient, type ModelClient } from './client';

export const DEFAULT_MODEL = 'claude-sonnet-5-5';

/** Live client when ANTHROPIC_API_KEY is set, scripted stub otherwise. */
export function makeClient(env: NodeJS.ProcessEnv = process.env): ModelClient {
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (key) return new AnthropicClient(key, env.SECOND_VOICE_MODEL?.trim() || DEFAULT_MODEL);
  return makeScriptedClient();
}

export function makeScriptedClient(): ModelClient {
  return new ScriptedClient({ ...runtimeHandlers, ...simHandlers, judge: scriptedJudge });
}
