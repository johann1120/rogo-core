import { FakeRunTools } from '../../src/agent-execution/core/run-tools/__fakes__/FakeRunTools.js';
import { describeRunToolsContract } from './RunTools.contract.js';

describeRunToolsContract('FakeRunTools', (entries) => new FakeRunTools(entries));
