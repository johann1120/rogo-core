// The control inputs' contract on their store-backed implementation over the in-memory CR store
// (`CrStoreControlInputs` on `FakeCrStore`, one-cr-store 6.5) — part of `pnpm check`.

import { randomUUID } from 'node:crypto';

import { ensureCrRow, TestCrControlInputs } from '../_helpers/store-facts.js';
import { crControlInputsContract } from './CrControlInputs.contract.js';

crControlInputsContract('CrStoreControlInputs over FakeCrStore', () => {
  let inputs = new TestCrControlInputs();
  return Promise.resolve({
    get inputs() {
      return inputs;
    },
    seed: () => {
      const crId = randomUUID();
      ensureCrRow(inputs.memory, crId);
      return Promise.resolve(crId);
    },
    reset: () => {
      inputs = new TestCrControlInputs();
      return Promise.resolve();
    },
  });
});
