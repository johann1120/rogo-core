// A gate's round-by-round history (_plans/gate-cycle-history.md): where a run
// sits in its gate, the earlier rounds from the committed step folders, and
// the section every producer and reviewer in the gate opens with. Pure — the
// I/O is `infrastructure/agents/execution/gate-history-builder.ts`.

export {
  type DocsNow,
  docsBaseOf,
  docsNowOf,
  isOtherProducersDocument,
  producerDocuments,
  renderDocsNow,
} from './docs-now.js';
export {
  type GatePosition,
  gateActivityTypes,
  gateBudgetFor,
  gatePositionOf,
  maxCyclesFor,
  REFUTER_ACTIVITY_TYPE,
} from './gate.js';
export { type GateNow, gateNowOf, renderGateNow } from './now.js';
export {
  GATE_HISTORY_CAP,
  type RenderGateHistoryInput,
  renderGateHistory,
  renderNowBlocks,
} from './render.js';
export { renderStillOpen, type StillOpenItem } from './still-open.js';
export {
  buildGateTrail,
  type GateTrail,
  roundInFlight,
  type StepFolder,
  type StepFolderFile,
  TRAIL_FILES,
  type TrailEntry,
  type TrailRound,
} from './trail.js';
export { type RoundVerification, verifiersToTell } from './verification.js';
