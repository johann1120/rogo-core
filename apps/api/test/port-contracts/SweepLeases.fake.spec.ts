import { FakeSweepLeases } from '../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';
import { describeSweepLeasesContract } from './SweepLeases.contract.js';

describeSweepLeasesContract('FakeSweepLeases', () => {
  let now = Date.now();
  return Promise.resolve({
    leases: new FakeSweepLeases(() => now),
    elapse: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  });
});
