// Strategy seam for the history section of an activity's prompt context.
// Resolved most-specific-first: exact activity type → role → base.
//
// The BASE builder is pure formatting (no I/O) so it lives here as the
// always-registered default: the CR's step trail is ON DISK (the executor
// writes every activity's output to `steps/<stepId>/cycle-<n>/`), so base
// history is just a reference to that folder — the agent reads what it needs
// (same reference-don't-inline model as the docs).
//
// The producers and reviewers of the three gates that cycle (design, plan,
// phase) register the gate history on top (`infrastructure/wiring.ts`,
// _plans/gate-cycle-history.md): every run in a gate is a fresh session, so
// from cycle 2 on it opens with what each earlier round delivered and
// decided, and at the phase gate with the files really uncommitted in the
// worktree. Anything it cannot read falls back to the base reference.

export interface CrHistoryInput {
  activityType: string;
  activityRole: string;
  // Repo-relative CR docs dir, e.g. `_rogo/change-requests/CR-3-add-x`.
  crDocsDirRel: string;
  // The run's position: `<stepId>/cycle-<n>` (`core/deliverables/layout.ts`),
  // which names the gate and the round.
  stepKey: string;
  // The implementation phase row, or null at CR level.
  phaseId: string | null;
  repositoryId: string;
  changeRequestId: string;
  changeRequestBranch: string;
  worktreePath: string;
  // Workflow-told facts (the gate states a reviewer's `assuranceLevel`).
  stepParameters: Readonly<Record<string, unknown>>;
  // The accumulated rejection comments this run is also handed — a
  // producer's revise turn. `[]` otherwise.
  reviewComments: readonly string[];
}

export interface CrHistory {
  text: string;
  // Set when the section already carries every round before this cycle: the
  // `## Review Comments` section then keeps only the lines of this round and
  // later (`[cycle <n>]`), so nothing is shown twice. Null = keep them all.
  reviewCommentsFromCycle: number | null;
}

export interface ICrHistoryBuilder {
  build(input: CrHistoryInput): Promise<CrHistory>;
  // A gate history's "Now" blocks alone — the state of the work as it is, from git: what a revise
  // keeps of the section (verified-review-cycle 5.3). Null: none. Absent: the builder has none.
  nowBlocks?(input: CrHistoryInput): Promise<string | null>;
}

// The base section: a pointer to the on-disk step trail.
export function baseCrHistoryText(crDocsDirRel: string): string {
  return (
    `## CR history\n\n` +
    `Prior activity outputs for this CR live in \`${crDocsDirRel}/steps/\` ` +
    `(one folder per workflow step; one \`cycle-<n>/\` per gate round; each holds ` +
    `\`output.md\` plus any produced docs). Read whatever prior outputs are relevant ` +
    `to this activity through \`cr_record\` (a step's \`record\`, \`delivery\`, \`verdict\` or ` +
    `its \`documents\`), and the branch's revision history through \`history\`, where your ` +
    `tools include them — never \`git log\` or \`cat\` in a shell.`
  );
}

class BaseCrHistoryBuilder implements ICrHistoryBuilder {
  build(input: CrHistoryInput): Promise<CrHistory> {
    return Promise.resolve({
      text: baseCrHistoryText(input.crDocsDirRel),
      reviewCommentsFromCycle: null,
    });
  }
}

const base: ICrHistoryBuilder = new BaseCrHistoryBuilder();
const byActivity = new Map<string, ICrHistoryBuilder>();
const byRole = new Map<string, ICrHistoryBuilder>();

export function registerCrHistoryBuilderForActivity(
  activityType: string,
  builder: ICrHistoryBuilder,
): void {
  byActivity.set(activityType, builder);
}

export function registerCrHistoryBuilderForRole(role: string, builder: ICrHistoryBuilder): void {
  byRole.set(role, builder);
}

export function resolveCrHistoryBuilder(activityType: string, role: string): ICrHistoryBuilder {
  return byActivity.get(activityType) ?? byRole.get(role) ?? base;
}

export function resetCrHistoryBuilders(): void {
  byActivity.clear();
  byRole.clear();
}
