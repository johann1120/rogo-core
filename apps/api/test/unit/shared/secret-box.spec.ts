import { describe, expect, it } from 'vitest';
import { signatureOf } from '../../../src/run-insights/core/bot-hooks/secrets.js';
import { SecretBox, SecretUnreadableError } from '../../../src/shared/core/domain/secrets.js';

const KEY = 'the pinned baseline key';
const SEALED_V1 = 'v1:AAECAwQFBgcICQoL:O4ygI8EF4r2RSEU4vNQTbQ:QD9gVs83OHsLZ1r6-BtIx98E5b5b-nNsw1E';
const PLAIN = 'rhs_pinned-baseline-secret';

describe('SecretBox', () => {
  it('opens a value sealed before the move', () => {
    expect(new SecretBox(KEY).open(SEALED_V1)).toBe(PLAIN);
  });

  it('seals to the v1 layout and opens what it sealed', () => {
    const box = new SecretBox(KEY);
    const sealed = box.seal(PLAIN);
    expect(sealed.split(':')).toHaveLength(4);
    expect(sealed.startsWith('v1:')).toBe(true);
    expect(sealed).not.toContain(PLAIN);
    expect(box.open(sealed)).toBe(PLAIN);
  });

  it('refuses another key, a changed value and another layout', () => {
    expect(() => new SecretBox('another key').open(SEALED_V1)).toThrow(SecretUnreadableError);
    expect(() => new SecretBox(KEY).open(`${SEALED_V1}A`)).toThrow(SecretUnreadableError);
    expect(() => new SecretBox(KEY).open(SEALED_V1.replace('v1:', 'v2:'))).toThrow(
      SecretUnreadableError,
    );
    expect(() => new SecretBox(KEY).open('not sealed')).toThrow(SecretUnreadableError);
  });
});

describe('signatureOf', () => {
  it('signs the exact body with the hook secret', () => {
    expect(signatureOf(PLAIN, '{"type":"cr.signal.needs_you"}')).toBe(
      'sha256=1fb271aa5fdf55536d28428191f9202138d2e1ad10a4d624fe9998c217888e0d',
    );
  });
});
