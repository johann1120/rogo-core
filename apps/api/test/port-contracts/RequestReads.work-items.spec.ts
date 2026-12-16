import { afterEach } from 'vitest';
import { getRequestReads } from '../../src/work-tracking/core/ports/RequestReads.port.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { buildTestApp, resetAllPorts } from '../integration/_setup.js';
import { describeRequestReads } from './RequestReads.contract.js';

afterEach(resetAllPorts);

describeRequestReads('WorkItemRequestReads', () => {
  buildTestApp();
  return { reads: getRequestReads(), store: getWorkItemStore() };
});
