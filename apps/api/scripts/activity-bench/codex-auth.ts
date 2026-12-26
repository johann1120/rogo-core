import { z } from 'zod';

const sessionTokens = z.object({
  access_token: z.string().min(1),
  id_token: z.string(),
  account_id: z.string(),
});
const plan = z.object({
  auth_mode: z.literal('chatgpt'),
  OPENAI_API_KEY: z.literal('').nullish(),
  tokens: sessionTokens.extend({ refresh_token: z.string().min(1) }),
});
const isolated = plan.extend({ tokens: sessionTokens.extend({ refresh_token: z.literal('') }) });

export function isolatedLogin(raw: string) {
  const result = plan.safeParse(JSON.parse(raw));
  if (!result.success) throw new Error('Missing Core Codex plan login');
  return JSON.stringify({
    auth_mode: result.data.auth_mode,
    tokens: { ...result.data.tokens, refresh_token: '' },
  });
}

export function trialLogin(token: string) {
  const result = isolated.safeParse(JSON.parse(token));
  if (!result.success) throw new Error('Invalid isolated Codex login');
  return { ...result.data, last_refresh: new Date().toISOString() };
}
