import { expect, it } from 'vitest';
import { isolatedLogin, trialLogin } from '../../../../scripts/activity-bench/codex-auth.js';

it('passes only a non-refreshable plan login to the isolated Codex process', () => {
  const source = {
    auth_mode: 'chatgpt',
    tokens: {
      account_id: 'fixture',
      id_token: 'identity',
      access_token: 'access',
      refresh_token: 'private',
      other: 'private',
    },
    other: 'private',
  };
  const raw = JSON.stringify(source);
  const token = isolatedLogin(raw);
  expect(token).not.toContain('private');
  expect(trialLogin(token).tokens).toEqual({
    account_id: 'fixture',
    id_token: 'identity',
    access_token: 'access',
    refresh_token: '',
  });
  expect(() => trialLogin(raw)).toThrow('Invalid isolated Codex login');
  expect(() => isolatedLogin(JSON.stringify({ ...source, OPENAI_API_KEY: 'fixture' }))).toThrow(
    'plan login',
  );
  expect(() => isolatedLogin(JSON.stringify({ ...source, auth_mode: 'apikey' }))).toThrow(
    'plan login',
  );
});
