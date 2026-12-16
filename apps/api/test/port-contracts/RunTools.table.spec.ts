import { RunToolTable } from '../../src/agent-execution/core/run-tools/RunTools.port.js';
import { describeRunToolsContract } from './RunTools.contract.js';

describeRunToolsContract('RunToolTable', (entries) => new RunToolTable(entries));
