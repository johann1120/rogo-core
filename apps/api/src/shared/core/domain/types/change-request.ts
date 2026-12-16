// The change request row itself — `domain-kernel`.

import type { AssuranceLevel } from '../../../../change-requests/core/domain/assurance-level.js';
import type { Carried } from '../../../../work-tracking/core/domain/carried.js';

// Subset of the Prisma ChangeRequest model — only the fields the API
// surfaces in Phase 3. Workflow / phase / artifact fields are added later.
export interface ChangeRequest {
  id: string;
  repositoryId: string;
  crNumber: number;
  slug: string;
  title: string;
  description: string | null;
  status: string;
  // bug | feature | change | chore. Null until someone classifies: the
  // requester at compose, or the intake analyst at persist.
  kind: string | null;
  // The operator's assurance-level pin for THIS CR — beats the repository's.
  // Optional/null means nothing pinned at CR scope.
  assuranceLevelPin?: AssuranceLevel | null;
  targetBranch: string;
  // Whether `cr_closer` lands the feature branch on the target branch once
  // integration is approved. True is the real-world path. False stops at the
  // pushed branch + PR — a cr:test / cr:drive run states it at create so the
  // run never moves the branch it targets. Create-only; not patchable.
  autoMerge: boolean;
  // Both null while the CR is a draft: its branch is cut from the base's
  // head when it starts (stage 2, chunk 4c). A draft made before that had
  // its branch from creation.
  featureBranchName: string | null;
  worktreePath: string | null;
  // The brief, kept on the row while the draft has no branch to write
  // `requirements.md` into. Optional so literal constructors stay valid.
  requirements?: string | null;
  // Which creation made this CR (`cr-intake:<intakeId>:C1`), when one did.
  originKey?: string | null;
  // What it was written against (_plans/initiatives-and-epics/detailed-design-stage4.md,
  // 7b): the commit its brief was written against, the intake's pin for its
  // repository, and the commit its branch is built on. Null when not known:
  // a CR made before 7b, or one whose intake pinned no commit here. Optional
  // so literal constructors stay valid.
  briefSha?: string | null;
  baseSha?: string | null;
  // Who started it: a person's sub, or `system:<id>` (7a). Null while a draft.
  startedBy?: string | null;
  // What its start carried from what it comes after (7a). Null before it starts.
  carried?: Carried | null;
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): the stop its start was given (null:
  // none), when its run reached it, and its release claim. Optional so literal constructors stay
  // valid.
  stopAfter?: string | null;
  stoppedAt?: Date | null;
  releasedBy?: string | null;
  releasedAt?: Date | null;
  // Set by cr_closer when the integrator opens a PR (GitHub). null for local
  // file repos and before integration.
  prUrl: string | null;
  createdBy: string | null;
  // Free-form extension point (JSONB). Today: `areas` — the request-intake
  // code-map classification. Optional so literal constructors in
  // tests stay valid; absent means "nothing recorded yet".
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  startedAt?: Date | null;
  completedAt?: Date | null;
  pausedAt?: Date | null;
  // Bumped atomically on every write the CR snapshot shows (ICrChangeNotifier).
  // Monotonic per CR; the page accepts a refetch only at or past the highest
  // revision it has seen.
  revision: number;
}

// The list row for the CR table's "phases N/M" column — counts over the
// current (non-superseded) generation of `implementation_phases`. Only
// `list()` computes these; a redo's superseded generation never counts.
export interface ListedChangeRequest extends ChangeRequest {
  phasesTotal: number;
  phasesCompleted: number;
}
