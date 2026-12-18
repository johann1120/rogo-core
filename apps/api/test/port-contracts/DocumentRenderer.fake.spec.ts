import { FakeDocumentRenderer } from '../../src/agent-execution/core/ports/__fakes__/FakeDocumentRenderer.js';
import { describeDocumentRendererContract } from './DocumentRenderer.contract.js';

describeDocumentRendererContract('FakeDocumentRenderer', () => new FakeDocumentRenderer());
