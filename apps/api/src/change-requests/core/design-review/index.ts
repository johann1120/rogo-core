// Public surface of the design-review core: the pure redline and the pure
// payload derivation the HTTP routes serialise. Nothing else is exported —
// the routes must not reach past this into the diff internals.

export type {
  CodeRedlineBlock,
  MermaidRedlineBlock,
  ProseRedlineBlock,
  RedlineBlock,
  RedlineOp,
  RedlineSection,
  RedlineSpan,
  SectionStatus,
  TableRedlineBlock,
} from './redline.js';
export { normaliseAnchor, redlineDocuments } from './redline.js';
export type {
  DesignRecordLike,
  DesignRevision,
  HighLevelDesignSource,
  MustAnswerInput,
  MustAnswerQuestion,
  Traceability,
  TraceabilityRow,
} from './review-state.js';
export {
  alternativesOf,
  DESIGN_REVIEW_SOURCES,
  designReviewProducer,
  designRevisions,
  detailedTraceabilityOf,
  highLevelDesignOf,
  isDesignReviewContract,
  MUST_ANSWER_LIMIT,
  normaliseQuestionId,
  selectMustAnswer,
  traceabilityOf,
} from './review-state.js';
