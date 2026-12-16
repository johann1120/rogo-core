// The existing accepted-output/document owners publish one consistent metadata capture.
export interface OverlapDocumentSource {
  readonly id: string;
  readonly path: string;
  readonly contentHash: string;
  readonly sourceContentHash: string;
  readonly activityRecordId: string | null;
  readonly sequence: number;
  readonly kind: 'brief' | 'delivery' | 'accepted_output';
}
export interface OverlapSources {
  readonly version: string;
  readonly documents: readonly OverlapDocumentSource[];
  readonly brief: { readonly contentHash: string } | null;
  readonly accepted: readonly { recordId: string; activityType: string; digest: string }[];
}

export interface OverlapSourceCapture {
  readonly identity: {
    readonly changeRequestId: string;
    readonly designVersion: string;
    readonly sourceVersion: string;
    readonly headSha: string | null;
    readonly baseSha: string | null;
  };
  readonly sources: OverlapSources;
}
export interface IOverlapSourceReader {
  // Bounded legacy semantic-hash preparation, outside metadata-only reads and admission.
  prepare(crId: string): Promise<void>;
  capture(crId: string): Promise<OverlapSourceCapture | null>;
  // The short publication transaction holds canonical source locks. No Git/model work here.
  publishIfCurrent(
    crId: string,
    identity: OverlapSourceCapture['identity'],
    publish: (transaction: unknown) => Promise<void>,
  ): Promise<boolean>;
}

// Multi-source publication shares one short transaction and a deterministic source lock order.
export interface IOverlapSourcePublication {
  publishPairIfCurrent(
    identities: readonly OverlapSourceCapture['identity'][],
    publish: (transaction: unknown) => Promise<void>,
  ): Promise<boolean>;
}

export interface IOverlapSourceContentReader {
  brief(crId: string): Promise<string | null>;
  // Exact currently accepted output, including hoisted/human results; never newest by path.
  delivery(crId: string, recordId: string): Promise<Record<string, unknown> | null>;
}

// Canonical selected bytes, shared by overlap and change-impact evidence construction.
export interface SelectedEvidenceDocument {
  readonly path: string;
  readonly content: string;
  readonly provenance: OverlapDocumentSource;
}
export interface ISelectedEvidenceDocuments {
  read(
    crId: string,
    sources: OverlapSources,
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly SelectedEvidenceDocument[] | null>;
}
