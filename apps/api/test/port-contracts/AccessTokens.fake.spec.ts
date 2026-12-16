import { randomUUID } from 'node:crypto';
import { FakeAccessTokens } from '../../src/organization/core/ports/__fakes__/FakeAccessTokens.js';
import { describeAccessTokens } from './AccessTokens.contract.js';

describeAccessTokens('FakeAccessTokens', () => {
  const tokens = new FakeAccessTokens();
  return {
    tokens,
    sign: (claims) => tokens.sign(claims),
    signWithUnknownKey: (claims) => tokens.sign(claims, randomUUID()),
    rotate: (keepPrevious) => {
      tokens.rotate(keepPrevious);
    },
    failKeys: (unavailable) => {
      tokens.failKeys(unavailable);
    },
    setNow: (now) => {
      tokens.now = () => now;
    },
  };
});
