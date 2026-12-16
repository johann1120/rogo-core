// In-memory DocumentSink. Keeps the draft as the shallow merge of every
// patch, and records every document and every patch in order, so a test can
// assert what a feature's run wrote and when. A path listed in `failingPaths`
// throws on write, as a real sink does on a store error.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import type {
  DocumentSink,
  DocumentSinkWriteMeta,
} from '../../../../change-requests/core/ports/DocumentSink.port.js';

export interface WrittenDocument {
  artifact: AgentArtifact;
  meta: DocumentSinkWriteMeta;
}

export class FakeDocumentSink implements DocumentSink {
  readonly written: WrittenDocument[] = [];
  readonly patches: Record<string, unknown>[] = [];
  readonly failingPaths = new Set<string>();
  private draft: Record<string, unknown> | null;

  constructor(draft: Record<string, unknown> | null = null) {
    this.draft = draft === null ? null : { ...draft };
  }

  writeArtifact(artifact: AgentArtifact, meta: DocumentSinkWriteMeta): Promise<void> {
    if (this.failingPaths.has(artifact.relativePath)) {
      return Promise.reject(new Error(`write failed: ${artifact.relativePath}`));
    }
    this.written.push({ artifact, meta });
    return Promise.resolve();
  }

  readDraft(): Promise<Record<string, unknown> | null> {
    return Promise.resolve(this.draft === null ? null : { ...this.draft });
  }

  // Copied as it arrives, as a real store serialises it: a draft patch shares
  // its arrays with the live draft state, which keeps growing after the write.
  mergeDraft(patch: Record<string, unknown>): Promise<void> {
    const copy = structuredClone(patch);
    this.patches.push(copy);
    this.draft = { ...this.draft, ...structuredClone(copy) };
    return Promise.resolve();
  }

  // The draft as it stands, for assertions.
  current(): Record<string, unknown> | null {
    return this.draft;
  }
}
