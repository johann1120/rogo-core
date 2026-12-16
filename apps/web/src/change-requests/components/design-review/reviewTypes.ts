// The design-review read model, exactly as `GET …/design-review/state`
// serialises it (apps/api/src/change-requests/features/design-review/design-review.routes.ts,
// apps/api/src/change-requests/core/design-review/redline.ts + review-state.ts).
//
// Duplicated here rather than imported, for the same reason `snapshotTypes.ts`
// duplicates `CrSnapshot`: the web tsc must not pull the api-only package graph
// in for a wire type it never validates. The verdict is the exception — it is a
// REQUEST body the server validates with the shared Zod schema, so its type
// comes from `@rogo/api-schemas` and cannot drift.

export type RedlineOp = 'equal' | 'insert' | 'delete';

// Word-level spans, computed SERVER-side. The surface renders exactly what it
// is given — it never diffs markdown in the browser (conventions.md).
export interface RedlineSpan {
  readonly op: RedlineOp;
  readonly text: string;
}

export interface ProseRedlineBlock {
  readonly kind: 'prose';
  readonly spans: readonly RedlineSpan[];
}

export interface CodeRedlineBlock {
  readonly kind: 'code';
  readonly lang: string;
  readonly text: string;
  readonly prevText: string | null;
  readonly changed: boolean;
}

export interface MermaidRedlineBlock {
  readonly kind: 'mermaid';
  readonly text: string;
  readonly prevText: string | null;
  readonly changed: boolean;
}

export interface TableRedlineBlock {
  readonly kind: 'table';
  readonly text: string;
  readonly changed: boolean;
}

export type RedlineBlock =
  | ProseRedlineBlock
  | CodeRedlineBlock
  | MermaidRedlineBlock
  | TableRedlineBlock;

// `changed` is the collapse switch (req §19); `status` says why, so a removed
// section can be announced as removed rather than merely different.
export type SectionStatus = 'unchanged' | 'modified' | 'added' | 'removed';

export interface RedlineSection {
  // `docSlug#headingSlug` — stable across revisions; the anchor space the
  // verdict's `comments[].sectionId` refers to.
  readonly id: string;
  // File NAME, not path: `design.md`, `review-summary.md` (the design record
  // keys `renderedDocuments` by file name).
  readonly doc: string;
  readonly title: string;
  readonly blocks: readonly RedlineBlock[];
  readonly contentHash: string;
  readonly changed: boolean;
  readonly status: SectionStatus;
}

export interface MustAnswerQuestion {
  readonly id: string;
  readonly question: string;
  readonly context: string | null;
  readonly answer: { readonly text: string; readonly answeredAt: string | null } | null;
}

export interface TraceabilityRow {
  readonly requirementId: string;
  readonly components: readonly string[];
  readonly verification: readonly {
    readonly method: string;
    readonly shape: string;
    readonly strategy: string;
  }[];
}

export interface Traceability {
  readonly rows: readonly TraceabilityRow[];
  // Set for a high-level design: its verification is in the detailed design's document.
  readonly verificationIn?: string | undefined;
  readonly notAddressed: readonly { readonly id: string; readonly reason: string }[];
  readonly derivedRequirements: readonly {
    readonly id: string;
    readonly statement: readonly string[];
    readonly fromDecisionId: string;
  }[];
}

// What the high-level design view reads from the revision under review
// (review-state.ts `highLevelDesignOf`, high-level-design 8.1): `highLevel`,
// unparsed, with the parent fields its views draw from. Optional fields are
// absent, never null. The same shape as the view's `SolutionDesignHighLevelSource`.
export interface HighLevelDesignSource {
  readonly highLevel: unknown;
  readonly components: readonly {
    readonly key?: string;
    readonly name: string;
    readonly change: string;
    readonly areas?: readonly string[];
    readonly kind?: string;
    readonly responsibility?: readonly string[];
  }[];
  readonly goals: readonly string[];
  readonly nonGoals: readonly string[];
  readonly decisions: readonly { readonly title: string; readonly decision: string }[];
  readonly risks: readonly { readonly risk: string; readonly mitigation?: string }[];
}

// The GET's `data` envelope contents.
export interface DesignReviewStatePayload {
  readonly revisionId: number;
  readonly priorRevisionId: number | null;
  readonly documents: readonly string[];
  readonly sections: readonly RedlineSection[];
  // Structured, straight off the design payload — never re-parsed from prose.
  readonly alternatives: readonly unknown[];
  readonly traceability: Traceability;
  // Null for a design recorded before the high-level design existed: no button.
  readonly highLevelDesign: HighLevelDesignSource | null;
  readonly mustAnswer: readonly MustAnswerQuestion[];
  // Non-null once a verdict has been posted: the bar renders the receipt.
  readonly verdict: PostedVerdict | null;
}

// The persisted verdict as it comes back on the GET. Structurally the request
// body, but read-only and defensively narrow.
export interface PostedVerdict {
  readonly verdict: 'approve' | 'approve_with_conditions' | 'revise';
  readonly revisionId: number;
  readonly conditions: readonly { readonly id: string; readonly condition: string }[];
  readonly comments: readonly { readonly id: string; readonly sectionId: string }[];
  // One fact per entry since 2026-09-25; the api reads the stored verdict
  // through `storedDesignReviewVerdictSchema`, so an older string arrives as
  // a one-entry list.
  readonly mustAnswer: readonly {
    readonly questionId: string;
    readonly answer: readonly string[];
  }[];
}
