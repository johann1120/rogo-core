// The ONE place the CR's on-branch layout is spelled out
// (_plans/git-derived-doneness.md, Phase 1). Every writer and every reader of
// `_rogo/change-requests/…` composes paths through these helpers — a path
// literal anywhere else is a bug, because the reconciler derives done-ness
// from exactly this shape and a drifted writer would be invisible to it.
//
//   feature/cr-<n>-<slug>                               ← the ONE CR branch
//   _rogo/change-requests/CR-<n>-<slug>/                ← CR docs dir
//     requirements.md · assessment/ · design/ · planning/ · plan.yaml …
//     steps/<stepId>/cycle-<k>/                         ← one step folder per run
//       result.md | result.json                         ← THE outcome file (defines done)
//       instructions.md · output.md · <rendered docs>
//       rejected.md                                     ← why the last result was refused
//       failed.md | abandoned.md | timed-out.md         ← explicit end markers
//
// `stepId` is the workflow step id (falls back to the activity record id for
// non-workflow callers); `cycle` is the 1-based gate round. Both are chosen by
// the executor and stamped on the AgentContext as `stepKey` so every producer
// (headless runner, hosted session, local Claude Code, UI scribe) writes into
// the same folder for the same step.

import { DEFAULT_CR_BRANCH_PREFIX } from '../../../shared/core/domain/repo-git-settings.js';
import { memberStepSuffix } from '../domain/activity-panel.js';

export const ROGO_DIR = '_rogo';
export const CHANGE_REQUESTS_DIR = `${ROGO_DIR}/change-requests`;
export const STEPS_DIR = 'steps';

// The outcome file. `.md` for verdict / marker / report steps, `.json` for a
// structured contract's payload. A step is done when its spec's result file
// is present and valid at the branch head.
export const RESULT_MD = 'result.md';
export const RESULT_JSON = 'result.json';
export const INSTRUCTIONS_MD = 'instructions.md';
export const OUTPUT_MD = 'output.md';

// Why the last delivered result file was REFUSED, written back into the step
// folder beside the brief that asked for it (vscode-producer-steps Phase 3).
// A human producer working in their own editor never sees the web UI, so
// without this the rejection reasons — schema violations and the contract's
// own gate rules alike — exist only on the activity record and the loop is
// broken at the one moment it matters. Not a deliverable: the reconciler
// ignores it, it is a message TO the producer.
export const REJECTION_MD = 'rejected.md';

// An operator overrode the parked gate this verdict belongs to
// (_plans/review-override.md): who, when and why, committed in their name
// beside the verdict it overrides. Not a deliverable: the reconciler reads
// only the result file and the end markers.
export const OVERRIDE_MD = 'override.md';

// End markers — a step that will never deliver says so in a file, so
// `git log` on the CR folder is the complete audit.
export const MARKER_FAILED = 'failed.md';
export const MARKER_ABANDONED = 'abandoned.md';
export const MARKER_TIMED_OUT = 'timed-out.md';
export const MARKER_FILES = [MARKER_FAILED, MARKER_ABANDONED, MARKER_TIMED_OUT] as const;
export type MarkerFile = (typeof MARKER_FILES)[number];

// The CR branch name — `<prefix>/cr-<n>-<slug>`, the prefix the repository's
// `settings.git.crBranchPrefix` (`feature` by default, `readRepoGitSettings`). Minted ONCE, in `ChangeRequestService.create`, and recorded on
// the row as `featureBranchName`; from there it travels as data
// (`ChangeRequest.featureBranchName`, `InteractiveTicket.branch`,
// `AgentContext.changeRequestBranch`). Nothing downstream recomputes it, so a
// CR created under an older shape keeps the branch it was born with. There is
// deliberately no inverse: a pushed ref is resolved by looking the recorded
// name up (`core/reconcile`), never by parsing it.
export function crBranch(
  crNumber: number,
  crSlug: string,
  prefix: string = DEFAULT_CR_BRANCH_PREFIX,
): string {
  return `${prefix}/cr-${String(crNumber)}-${crSlug}`;
}

// `cr-<n>-<slug>` — the CR's on-disk directory name under `<repo>-worktrees/`
// (repo-managment/folder-structure.md). The ONE place that name is composed:
// `worktree-layout.ts` takes it as a value and never builds it, so a worktree,
// a dev's sibling worktree and the branch all agree by construction.
//
// Derived from the row's own fields, exactly like `crBranch` above, and for the
// same reason: there is deliberately **no inverse**. A path is resolved by
// looking the CR up and re-deriving this, never by parsing a directory name.
// `@@unique([repositoryId, crNumber])` is what makes it unique inside one
// repo's worktrees root.
export function crKey(crNumber: number, crSlug: string): string {
  return `cr-${String(crNumber)}-${crSlug}`;
}

// `CR-<n>-<slug>` — the folder name, also used as the human-facing CR key.
export function crFolderName(crNumber: number, crSlug: string): string {
  return `CR-${String(crNumber)}-${crSlug}`;
}

// Repo-root-relative CR docs dir.
export function crDocsDirRel(crNumber: number, crSlug: string): string {
  return `${CHANGE_REQUESTS_DIR}/${crFolderName(crNumber, crSlug)}`;
}

export function requirementsPathRel(crNumber: number, crSlug: string): string {
  return `${crDocsDirRel(crNumber, crSlug)}/${REQUIREMENTS_MD}`;
}

// The CR-wide document profile, resolved at design triage and read (never
// re-resolved) by every downstream activity (doc-catalog Phase 2).
export const DOCUMENTS_PROFILE_JSON = 'documents-profile.json';

export function crDocumentsProfileRel(crNumber: number, crSlug: string): string {
  return `${crDocsDirRel(crNumber, crSlug)}/${DOCUMENTS_PROFILE_JSON}`;
}

// The plan file (`plan-phases-and-steps.md` Design §1) — phases and their
// steps, as `planFileSchema` parses it. Rendered once by the release-plan
// renderer, updated in place by `IPlanFileStore` from there. `plan.md` is
// retired; nothing writes it any more.
export const PLAN_FILE_YAML = 'plan.yaml';

export function crPlanFileRel(crNumber: number, crSlug: string): string {
  return `${crDocsDirRel(crNumber, crSlug)}/${PLAN_FILE_YAML}`;
}

// The phase plan — the running phase's slice of `plan.yaml`, rendered by the
// `phase_planner` system step (pipeline-efficiency #3). One file at the CR
// docs root, rewritten at the start of every phase; each phase's copy stays
// in its step folder. The `phase_plan_doc` directive reads this path.
export const PHASE_PLAN_MD = 'phase-plan.md';

export function crPhasePlanRel(crNumber: number, crSlug: string): string {
  return `${crDocsDirRel(crNumber, crSlug)}/${PHASE_PLAN_MD}`;
}

// Sub-document sets rendered by the analyst / designer / planner / reviewer
// stages. `implementation` is the phase-stage set (the code review's verdict).
export function crSubdirRel(
  crNumber: number,
  crSlug: string,
  subdir: 'assessment' | 'design' | 'planning' | 'implementation',
): string {
  return `${crDocsDirRel(crNumber, crSlug)}/${subdir}`;
}

// `<stepId>/cycle-<k>` — the step folder key, relative to `steps/`.
export function stepKey(stepId: string, cycle: number): string {
  return `${stepId}/cycle-${String(cycle)}`;
}

/**
 * The step id an ACTIVITY writes its trail under.
 *
 * A gate step is one id but can run several activities in the same cycle —
 * L2's design review is four parallel single-concern reviewers (review-levels
 * Phase 5), and every one of them delivers a `result.json`. Keyed by the gate
 * alone they would all write the same path: three of the four deliverables
 * silently lost, and four concurrent `git add`s on one index on top of that.
 *
 * So the activity type joins the id. A step that runs one activity is
 * unaffected in everything but its folder name, and a reader can still see at
 * a glance which step a folder belongs to because the gate's id is the prefix.
 */
export function activityStepId(stepId: string, activityType: string): string {
  return `${stepId}--${activityType}`;
}

// A panel member's step id: `activityStepId(stepId, type) + memberStepSuffix(key)`
// (`…--design_review_l2~m1`, _plans/review-panels.md "One identity per member").
// Its parts — the step id the member stands in for, without the suffix, and the
// member's key (`m1`, …) — or null for any other step id (a single agent's, a
// consolidator's). The key is `panelMemberKey`'s `m<n>`.
const MEMBER_STEP_ID_RE = /^([^/~]+)~(m\d{1,6})$/;

export function parseMemberStepId(stepId: string): { stepId: string; key: string } | null {
  const m = MEMBER_STEP_ID_RE.exec(stepId);
  const base = m?.[1];
  const key = m?.[2];
  if (base === undefined || key === undefined) return null;
  // Composed back the way the executor composes it, so the two cannot drift.
  return `${base}${memberStepSuffix(key)}` === stepId ? { stepId: base, key } : null;
}

/**
 * The step id of a PHASE step, with the phase it ran in.
 *
 * A phase step's id is the template's index: `default-phase-2` is the third
 * step of the phase template, whichever phase is running. Keyed by that alone
 * every phase's steps share one folder, and a folder is what "delivered" is
 * read from — so the moment phase 2's review ticket opened, the reconciler
 * found phase 1's approved `result.json` sitting there and resolved phase 2 as
 * approved with it (CR-8, 2026-09-11). The phase number goes in front so a
 * listing of `steps/` groups by phase.
 */
export function phaseStepId(phaseNumber: number, stepId: string): string {
  return `phase-${String(phaseNumber)}--${stepId}`;
}

// The inverse of `stepKey`: `<stepId>/cycle-<k>` → its parts, or null for
// anything else. A context carries the key it runs under; the gate history
// reads the gate and the round back out of it (_plans/gate-cycle-history.md).
const STEP_KEY_RE = /^([^/]+)\/cycle-(\d{1,6})$/;

export function parseStepKey(key: string): { stepId: string; cycle: number } | null {
  const m = STEP_KEY_RE.exec(key);
  if (!m?.[1] || !m[2]) return null;
  return { stepId: m[1], cycle: Number.parseInt(m[2], 10) };
}

// The inverse of `phaseStepId`: the phase number and the template's step id,
// or null for a CR-level step id.
const PHASE_STEP_ID_RE = /^phase-(\d{1,6})--(.+)$/;

export function parsePhaseStepId(stepId: string): { phaseNumber: number; stepId: string } | null {
  const m = PHASE_STEP_ID_RE.exec(stepId);
  if (!m?.[1] || !m[2]) return null;
  return { phaseNumber: Number.parseInt(m[1], 10), stepId: m[2] };
}

// Repo-root-relative step folder.
export function stepDirRel(crNumber: number, crSlug: string, key: string): string {
  return `${crDocsDirRel(crNumber, crSlug)}/${STEPS_DIR}/${key}`;
}

export function stepFileRel(crNumber: number, crSlug: string, key: string, file: string): string {
  return `${stepDirRel(crNumber, crSlug, key)}/${file}`;
}

export interface ParsedStepPath {
  crNumber: number;
  crSlug: string;
  stepId: string;
  cycle: number;
  stepKey: string;
  // Path of the file inside the step folder (`result.md`, `docs/x.md`, …).
  file: string;
}

// Bounded classes keep the regex linear; slug/stepId never contain `/`.
const STEP_PATH_RE =
  /^_rogo\/change-requests\/CR-(\d{1,9})-([^/]+)\/steps\/([^/]+)\/cycle-(\d{1,6})\/(.+)$/;

// Recognise a committed path as living inside a step folder. Returns null for
// anything else — the reconciler and the push webhook both key on this.
export function parseStepPath(relPath: string): ParsedStepPath | null {
  const m = STEP_PATH_RE.exec(relPath);
  if (!m) return null;
  const [, num, slug, stepId, cycle, file] = m;
  if (!num || !slug || !stepId || !cycle || !file) return null;
  const cycleN = Number.parseInt(cycle, 10);
  return {
    crNumber: Number.parseInt(num, 10),
    crSlug: slug,
    stepId,
    cycle: cycleN,
    stepKey: stepKey(stepId, cycleN),
    file,
  };
}

export const REQUEST_FILES_DIR = 'files';
export const REQUEST_FILES_INNER = 'node_modules';
export const REQUEST_FILES_SET = 'files/.recorded';

export function requestFilesDirRel(crDocsDir: string): string {
  return `${crDocsDir}/${REQUEST_FILES_DIR}/${REQUEST_FILES_INNER}`;
}

export const REQUIREMENTS_MD = 'requirements.md';
