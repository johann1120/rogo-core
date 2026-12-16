import { afterEach } from 'vitest';
import { getRequestProgress } from '../../src/dispatch/core/ports/RequestProgress.port.js';
import { buildTestApp, resetAllPorts } from '../integration/_setup.js';
import { describeRequestProgress } from './RequestProgress.contract.js';

afterEach(resetAllPorts);

describeRequestProgress('ProductProgress', () => {
  buildTestApp();
  return getRequestProgress();
});
