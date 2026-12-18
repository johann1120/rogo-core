import { LibraryDocumentRenderer } from '../../src/agent-execution/infrastructure/documents/LibraryDocumentRenderer.js';
import { describeDocumentRendererContract } from './DocumentRenderer.contract.js';

describeDocumentRendererContract('LibraryDocumentRenderer', () => new LibraryDocumentRenderer());
