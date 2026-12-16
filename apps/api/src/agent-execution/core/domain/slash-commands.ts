// The `/rogo-verdict` skill — how a developer working a ticket in their OWN
// worktree (VS Code over Remote-SSH, a `user_session`) delivers a step's
// result. A Claude Code SKILL now (`.claude/skills/rogo-verdict/SKILL.md`,
// harness-session-modes Phase 4), invoked the same way the slash command was;
// the legacy command path stays in the exclusion list so a worktree provisioned
// before the move never carries it into a commit.
//
// Which harness's tooling a dev worktree gets is the USER-SESSION LAUNCHER's
// decision (`IUserSessionLauncher.toolingFiles`): Claude Code's returns this
// skill, dsh's returns nothing until its bundle can carry one — the brief in
// the step folder already states the delivery contract for both.
//
// It is no longer provisioned into CR worktrees (architecture-review Phase
// 13). That was the legacy web-session track: a Claude Code web session on the
// CR branch, told by this file how to report back. An interactive contract
// session is explicitly told NOT to use the command (`AgentSessionService`
// runs those with no project settings, because the command contradicts a
// read-only contract outright).
//
// ONE command, not one per deliverable kind (vscode-producer-steps Phase 2).
// The command is provisioned per WORKTREE; the deliverable is per STEP, and a
// single CR has structured producers (`result.json` — a contract payload held
// to a schema), prose producers and verdict reviewers (`result.md` with a
// `VERDICT:` line) side by side. So the command names no file at all: it
// defers to `instructions.md`, which `human-loop.ts` already writes into the
// step folder with the exact path, the exact shape and the schema. A second
// command would make the dev pick which to type, and a third the next time a
// deliverable kind appears.
//
// The fallback below covers a step folder with no brief — a `human`-kind
// ticket gets no `instructions.md` — and states the `result.md` contract the
// reconciler consumes (core/deliverables). The file is written in place in the
// dev worktree's step folder and never committed: the CR folder is Rogo's
// bookkeeping, git-ignored, and Rogo reads it from the worktree on this box
// (_plans/cr-lands-as-one-commit.md D6).

import {
  INSTRUCTIONS_MD,
  REJECTION_MD,
  RESULT_MD,
  stepDirRel,
  stepFileRel,
  VERDICT_FORMAT_DOC,
} from '../../../change-requests/core/deliverables/index.js';

export interface ProvisionedFile {
  relPath: string;
  content: string;
}

const ROGO_VERDICT_COMMAND = `---
description: Hand the finished result of a Rogo step to Rogo. ONLY when the operator has explicitly told you to deliver — never on your own initiative, and never because the work looks done.
---

You are completing an interactive Rogo step. Its folder is \`$ARGUMENTS\`
(repo-relative, \`_rogo/change-requests/CR-<n>-<slug>/steps/<stepId>/cycle-<k>\`).
If no argument was given, find the step folder whose \`instructions.md\` you were
asked to follow.

## Before anything else: the operator decides when this delivers
The hand-over at the end is irreversible in the way that matters — Rogo reads
the file, marks the step done and the workflow moves on. There is no review
after it. So: do the work, show the operator exactly what the deliverable will
say, and hand it over only once they have answered yes.

Never treat any of these as approval — they are the four ways this goes wrong:
finishing the work, a result that looks obviously correct, having been asked to
fix a rejection, or running out of anything else to do. Never end the session
instead of asking. If you are unsure whether you were told to deliver, you were
not.

## Read the context first
Everything Rogo knows about this change request lives in the repository:
- \`_rogo/change-requests/CR-*/\` — the canonical docs (\`requirements.md\`,
  \`assessment/\`, \`design/\`, \`planning/\`, \`plan.yaml\`, \`phase-plan.md\` when present)
  and \`steps/<stepId>/cycle-<k>/\` (every prior step's files — the history).
- \`git log\` / \`git diff\` on this branch — the actual code changes under review.

Read what's relevant before deciding. Don't rush — investigate, and collaborate
with the human driving this session.

## What this step owes — read \`$ARGUMENTS/${INSTRUCTIONS_MD}\` first
That file is Rogo's brief for THIS step, and it is authoritative. It names the
exact file to write, what has to be in it, and — for a structured step — the
JSON schema Rogo holds it to when it reads your file. Follow it. Do not
guess a filename, and do not copy one from another step's folder.

There is no local validator, deliberately: Rogo re-runs the whole contract on
your file, so a rule can reject a file that is perfectly well-formed JSON.
When it does, the reasons are written to \`$ARGUMENTS/${REJECTION_MD}\` in this
folder — read them, fix, then show the operator the fix and ask before handing
it over again. The step stays open for exactly that. A rejection is not standing
permission to keep resubmitting: the correction is where a session is most
tempted to close the loop unasked, and it is still a delivery.

**No \`${INSTRUCTIONS_MD}\` in the folder?** Then this is a plain verdict step:
write \`$ARGUMENTS/${RESULT_MD}\` with EXACTLY this shape (the first line is
parsed):

${VERDICT_FORMAT_DOC}

Outcome guide:
- **Reviewer** step → \`approved\` or \`rejected\`.
- **Producer** step (design / plan / code) → \`completed\` when the work is done.
- \`abandoned\` → the change request should be dropped.

## Then hand it over: write the file in place — no commit, no push
The step folder is Rogo's own: git ignores it, and Rogo reads it from this
worktree. Never \`git add\`, commit or push anything under
\`_rogo/change-requests/\` — a commit of it is refused, and nothing on the branch
is what Rogo reads for this step. Write the file in two moves, so Rogo never
reads half of it: write \`<the file the brief named>.tmp\` beside it, then
\`\`\`bash
mv $ARGUMENTS/<the file the brief named>.tmp $ARGUMENTS/<the file the brief named>
\`\`\`

Rogo reads the file, marks the step done, and the workflow resumes. Done.
`;

// Where the skill lives in a dev worktree, and where the slash command used to.
export const ROGO_VERDICT_SKILL_PATH = '.claude/skills/rogo-verdict/SKILL.md';
export const LEGACY_ROGO_VERDICT_COMMAND_PATH = '.claude/commands/rogo-verdict.md';
export const ROGO_START_SKILL_PATH = '.claude/skills/rogo-start/SKILL.md';
export const ROGO_CLAUDE_MD_PATH = 'CLAUDE.md';
// The machine-readable half. The button already CHOSE a ticket — this records
// which, so nothing downstream has to re-derive it from prose or guess between
// several pending ones.
//
// Beside the CR's documents under `_rogo/`, but unlike everything else there it
// is per-worktree and never committed (`PROVISIONED_TOOLING_PATHS` excludes
// it): one Rogo directory in the tree, not two near-identical ones.
export const ROGO_CURRENT_TICKET_PATH = '_rogo/current-ticket.json';

// Rogo's OWN tooling in a worktree, never part of the change: every path a
// provisioning step writes, or ever wrote (CR and dev worktrees alike). The
// git service excludes these from every commit — a whole-tree
// `phase_committer` commit once swept `/rogo-verdict` into a docs-only CR and
// the reviewer rightly rejected the branch for it. The legacy command path
// stays listed for the worktrees that still carry it.
export const PROVISIONED_TOOLING_PATHS: readonly string[] = [
  ROGO_VERDICT_SKILL_PATH,
  LEGACY_ROGO_VERDICT_COMMAND_PATH,
  ROGO_START_SKILL_PATH,
  ROGO_CLAUDE_MD_PATH,
  ROGO_CURRENT_TICKET_PATH,
];

// A DEV worktree (VS Code over Remote-SSH) sits on the developer's own branch
// `dev/<user>/cr-<id>`, not on the CR branch — see
// _plans/vscode-remote-sessions.md Phase 2. Rogo reads the step's result from
// that worktree's step folder, so the hand-over needs no refspec; what the dev
// copy adds is the nudge, and a word on the branch: nothing pushed to it is
// what this step is read from.
export function devVerdictCommand(crBranch: string, reconcileUrl?: string): string {
  // The file is the delivery; this is only a NUDGE. The reconcile endpoint
  // runs the same sweep the timer runs, just now instead of within
  // WEBHOOK_RECONCILE_INTERVAL_MS (5 min by default). It is deliberately
  // `|| true`: a failed curl must never look like a failed delivery, because
  // the file is in place and the timer will pick it up regardless.
  const nudge =
    reconcileUrl === undefined
      ? ''
      : `curl -fsS -X POST ${reconcileUrl} >/dev/null || true   # nudge Rogo; the file is what counts\n`;
  const handOver =
    'mv $ARGUMENTS/<the file the brief named>.tmp $ARGUMENTS/<the file the brief named>\n';
  return ROGO_VERDICT_COMMAND.replace(handOver, `${handOver}${nudge}`).replace(
    '## Then hand it over: write the file in place — no commit, no push',
    [
      '## Then hand it over: write the file in place — no commit, no push',
      '',
      `You are on your own branch, off \`${crBranch}\`. Pushing to either does not`,
      'deliver this step: Rogo reads the file from this worktree.',
    ].join('\n'),
  );
}

// The same body as the command, under a skill's frontmatter. `name` is what a
// skill needs that a command did not; everything below the frontmatter is
// byte-identical, so the two specs that pin the body keep pinning it.
export function devVerdictSkill(crBranch: string, reconcileUrl?: string): string {
  return devVerdictCommand(crBranch, reconcileUrl).replace(
    /^---\ndescription:/,
    '---\nname: rogo-verdict\ndescription:',
  );
}

// `/rogo-start` — the first thing run in a dev worktree.
//
// A dev worktree opens at the REPOSITORY root, and the live step's brief is
// five levels down (`_rogo/change-requests/CR-<n>-<slug>/steps/<stepId>/
// cycle-<k>/instructions.md`). Nothing at the root says which step is live, so
// the folder reads as the plain product repo: a person scanning the Explorer
// finds `steps/` only by knowing to look, and the nearest wrong guess — the
// `_adf/` litter an older pipeline committed — is a brief for a different CR
// entirely.
//
// The facts `/rogo-start` and `CLAUDE.md` name. Everything here is known at
// provisioning time; nothing is derived from the tree, so what lands in the
// worktree cannot drift from the ticket that produced it.
export interface StepBriefFacts {
  // The ticket this worktree was opened for. Recorded so nothing downstream
  // has to guess between several pending ones.
  ticketId: string;
  crId: string;
  crNumber: number;
  crSlug: string;
  crTitle: string;
  // The activity this ticket is for, e.g. `design_review_l3`.
  activityType: string;
  // Display name from the activity roster, e.g. "Design Review L3".
  activityLabel: string;
  // `<stepId>/cycle-<k>` — the executor's own key, so the folder named here is
  // the folder the step actually wrote into.
  stepKey: string;
  // The branch a result has to land on.
  crBranch: string;
}

// The prose half. `ROGO_CURRENT_TICKET_PATH` is the authority on WHICH step is
// live — this file walks the reader through using it, and never restates the
// step as fact, because the JSON is refreshed on every open and prose in a
// file nobody rewrote is how a developer ends up working last cycle's folder.
export function devStartSkill(facts: StepBriefFacts, openTicketsUrl?: string): string {
  const stepsDir = stepDirRel(facts.crNumber, facts.crSlug, '');
  return `---
name: rogo-start
description: Orient in this Rogo dev worktree — which change request, which step, and what that step owes. Run this first.
---

# Start here

This worktree is open for ONE step of a Rogo change request, not as a general
checkout of this repository.

## 1. Which step is live

Read \`${ROGO_CURRENT_TICKET_PATH}\`. It names the ticket id, the activity, the
step key, and the path to that step's \`${INSTRUCTIONS_MD}\`. Read it rather
than guessing from folder names: a gate can have several steps open at once and
the newest folder is not reliably yours.

**Then check it is still live.** Rogo writes that file when the workspace is
opened from the UI and never again, so the moment you deliver a step it names
work that is finished. Do not take it on trust:
${
  openTicketsUrl === undefined
    ? `ask the operator which step is live — this worktree was provisioned
without an API URL, so there is nothing here to check against.`
    : `\`\`\`bash
curl -fsS ${openTicketsUrl}
\`\`\`

That lists every ticket still PENDING on this change request. It, not the JSON,
decides what you work:

- The JSON's \`ticketId\` is in the list → it is live. Work it.
- It is not, and the list holds exactly ONE ticket → that one is what this
  worktree is owed. **Ordinary, not an error**: you delivered the step the file
  names and the gate opened the next one. Work it, and say at the top of your
  first reply which step you picked up and why.
- It is not, and the list holds SEVERAL → name them and ask the operator which
  is yours. A gate opens every review of a cycle at once and only they know.
- The list is empty → nothing on this CR is waiting on a person. Stop. The
  pipeline is either running a headless step or finished.`
}

When this file was generated the live step was **${facts.activityLabel}**
(\`${facts.activityType}\`) on **CR-${String(facts.crNumber)}** — the weakest
claim on this page, and older than either of the two above.

## 2. The brief

The \`instructions\` path in that JSON is the brief for the step and states the
output contract it will be held to. It is authoritative; everything here only
points at it.

Prior steps' outputs are siblings under \`${stepsDir}\` — one folder per step,
one \`cycle-<n>/\` per gate round. A reviewer reads the producer's output
there; a producer reads the reviewers' findings there.

## 3. Deliver

Run \`/rogo-verdict\`. It writes the result file this step expects into the step
folder of this worktree, where Rogo reads it. Never commit or push it to
\`${facts.crBranch}\` instead: the step folder is Rogo's, git ignores it, and a
pushed copy is not what this step is read from.

## If the JSON names a step that is no longer pending

Expect it. The file is written once, when the workspace is opened, so every
delivery you make leaves it naming finished work. The pending list above is the
live answer and the rules there are the whole rule: one entry is yours, several
means ask, none means stop.

What stays forbidden is inventing work that is on nobody's list — a step that
is neither in the JSON nor pending was never assigned, however obviously it
comes next. Clicking **Open in VS Code** rewrites every file here, including
that JSON, and is how the operator moves this worktree to a different CR.

## Ignore \`_adf/\`

Litter from an older pipeline, committed into this repository before the
\`_rogo/\` layout existed. The \`${INSTRUCTIONS_MD}\` inside it belongs to a
different change request. Every live document is under \`_rogo/\`.
`;
}

export function devClaudeMd(facts: StepBriefFacts): string {
  return `# Rogo change-request worktree — CR-${String(facts.crNumber)}

This directory is checked out for ONE step of a Rogo change request, not as a
general checkout of this repository. Before doing anything else:

1. Read \`${ROGO_CURRENT_TICKET_PATH}\` — it names the step that is live right
   now (ticket id, activity, and the path to that step's \`${INSTRUCTIONS_MD}\`).
   Rogo rewrites it every time the workspace is opened.
2. Read that \`${INSTRUCTIONS_MD}\`. It is the brief, and it states the output
   contract the step is held to.
3. Do the work, then show the operator what you produced and stop.

\`/rogo-start\` walks all of that.

- **Change request** — CR-${String(facts.crNumber)}: ${facts.crTitle}
- **Result branch** — \`${facts.crBranch}\`

\`_adf/\` is litter from an older pipeline and belongs to a different change
request. Every live document is under \`_rogo/\`.
`;
}

/**
 * `_rogo/current-ticket.json` — which ticket this worktree was opened for.
 *
 * The "Open in VS Code" button is a POST with the ticket in hand, so the
 * choice is already made server-side; this records it instead of leaving
 * `/rogo-start` to infer it. That matters in the case prose cannot cover: a
 * gate running several `user_session` validators, or parallel phases, leaves
 * MORE THAN ONE ticket pending on the same CR, and a skill that asked the API
 * for "the open ticket" would have to guess between them.
 *
 * One file, one id, rewritten on every open.
 */
export function devCurrentTicketJson(facts: StepBriefFacts): string {
  return `${JSON.stringify(
    {
      ticketId: facts.ticketId,
      crId: facts.crId,
      crNumber: facts.crNumber,
      activityType: facts.activityType,
      activityLabel: facts.activityLabel,
      stepKey: facts.stepKey,
      crBranch: facts.crBranch,
      instructions: stepFileRel(facts.crNumber, facts.crSlug, facts.stepKey, INSTRUCTIONS_MD),
    },
    null,
    2,
  )}\n`;
}

// Claude Code's tooling for a DEV worktree (`ClaudeUserSessionLauncher
// .toolingFiles`): `/rogo-start` to orient and `/rogo-verdict` to deliver,
// both rewritten for the CR branch and the live step on every provision.
//
// `step` is null for a caller that does not know which step the worktree is
// open for — the verdict skill still works (it reads the ticket), so the
// start skill is simply not written rather than written with a guess.
export function devVerdictSkillFiles(
  crBranch: string,
  reconcileUrl?: string,
  step?: StepBriefFacts | null,
  openTicketsUrl?: string,
): ProvisionedFile[] {
  const files: ProvisionedFile[] = [
    {
      relPath: ROGO_VERDICT_SKILL_PATH,
      content: devVerdictSkill(crBranch, reconcileUrl),
    },
  ];
  if (step != null) {
    files.push(
      { relPath: ROGO_START_SKILL_PATH, content: devStartSkill(step, openTicketsUrl) },
      { relPath: ROGO_CLAUDE_MD_PATH, content: devClaudeMd(step) },
      { relPath: ROGO_CURRENT_TICKET_PATH, content: devCurrentTicketJson(step) },
    );
  }
  return files;
}
