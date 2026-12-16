import { FakeSweepCursors } from '../../src/shared/core/ports/__fakes__/FakeSweepCursors.js';
import { describeSweepCursorsContract } from './SweepCursors.contract.js';

describeSweepCursorsContract('FakeSweepCursors', () =>
  Promise.resolve({ cursors: new FakeSweepCursors() }),
);
