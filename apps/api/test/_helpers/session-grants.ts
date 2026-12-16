import { afterEach, beforeEach } from 'vitest';
import { EveryoneGrants } from '../../src/organization/core/grants/EveryoneGrants.js';
import { registerGrants, resetGrants } from '../../src/organization/core/ports/Grants.port.js';

export function withSessionTestGrants() {
  beforeEach(() => {
    registerGrants(new EveryoneGrants());
  });
  afterEach(() => {
    resetGrants();
  });
}
