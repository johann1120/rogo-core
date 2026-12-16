// `/rogo-verdict` — the ONE delivery command a dev worktree carries
// (vscode-producer-steps Phase 2).
//
// The command is provisioned per worktree; the deliverable is per step. So it
// must never name a result file of its own — it defers to the step's
// `instructions.md`, which already carries the exact path and shape. What it
// DOES own is the hand-over — the file written in place, never committed
// (_plans/cr-lands-as-one-commit.md D6) — and the reconcile nudge, because
// those are properties of the worktree, not of the step.

import { describe, expect, it } from 'vitest';
import {
  devStartSkill,
  devVerdictCommand,
  devVerdictSkill,
  devVerdictSkillFiles,
  ROGO_CURRENT_TICKET_PATH,
  ROGO_START_SKILL_PATH,
  ROGO_VERDICT_SKILL_PATH,
  type StepBriefFacts,
} from '../../../src/agent-execution/core/domain/slash-commands.js';
import { ClaudeUserSessionLauncher } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeUserSessionLauncher.js';
import {
  INSTRUCTIONS_MD,
  REJECTION_MD,
  RESULT_MD,
} from '../../../src/change-requests/core/deliverables/index.js';

const CR_BRANCH = 'feature/cr-abc';

describe('devVerdictCommand', () => {
  it('defers to the step brief instead of hardcoding a result file', () => {
    const cmd = devVerdictCommand(CR_BRANCH);
    expect(cmd).toContain(`$ARGUMENTS/${INSTRUCTIONS_MD}`);
    // The hand-over names the brief's file, not one the command chose.
    expect(cmd).toContain(
      'mv $ARGUMENTS/<the file the brief named>.tmp $ARGUMENTS/<the file the brief named>',
    );
    expect(cmd).not.toContain(`mv $ARGUMENTS/${RESULT_MD}`);
  });

  it('keeps the result.md contract as the no-brief fallback', () => {
    const cmd = devVerdictCommand(CR_BRANCH);
    expect(cmd).toContain(`$ARGUMENTS/${RESULT_MD}`);
    expect(cmd).toContain('VERDICT:');
  });

  it('points a rejected producer at the reasons file, not the web UI', () => {
    expect(devVerdictCommand(CR_BRANCH)).toContain(`$ARGUMENTS/${REJECTION_MD}`);
  });

  // The step folder is Rogo's: git ignores it and Rogo reads it from the worktree. A commit or a
  // push of it is exactly what the plan removed.
  it('never commits or pushes the step folder, and says why', () => {
    const cmd = devVerdictCommand(CR_BRANCH);
    // No command line stages, commits or pushes; the prose says never to.
    expect(cmd).not.toMatch(/^git (add|commit|push)\b/m);
    expect(cmd).not.toContain('core.hooksPath');
    expect(cmd).toContain('no commit, no push');
    expect(cmd).toContain(`off \`${CR_BRANCH}\``);
  });

  it('adds the reconcile nudge only when an API URL is known, and never fails the delivery', () => {
    expect(devVerdictCommand(CR_BRANCH)).not.toContain('curl');
    const withUrl = devVerdictCommand(
      CR_BRANCH,
      'https://box:3000/api/change-requests/abc/reconcile',
    );
    expect(withUrl).toContain(
      'curl -fsS -X POST https://box:3000/api/change-requests/abc/reconcile',
    );
    expect(withUrl).toContain('|| true');
    // Order matters — nudging before the file is in place tells Rogo to look at nothing.
    expect(withUrl.indexOf('mv $ARGUMENTS/')).toBeLessThan(withUrl.indexOf('curl'));
  });

  // The hand-over ends the step — Rogo reads the file and the workflow moves on.
  // The skill has to ask before that, or it delivers the moment it runs out of
  // work and the person driving the session never got a look.
  it('asks the operator before delivering, above the hand-over block', () => {
    const cmd = devVerdictCommand(CR_BRANCH);
    const heading = '## Before anything else: the operator decides when this delivers';
    expect(cmd).toContain(heading);
    expect(cmd.indexOf(heading)).toBeLessThan(cmd.indexOf('mv $ARGUMENTS/'));
    // The four things a session mistakes for approval, named so it cannot.
    expect(cmd).toContain('If you are unsure whether you were told to deliver, you were');
  });

  it('is provisioned as a SKILL, at the one path the exclusion list knows', () => {
    const files = devVerdictSkillFiles(CR_BRANCH);
    expect(files.map((f) => f.relPath)).toEqual([ROGO_VERDICT_SKILL_PATH]);
    expect(ROGO_VERDICT_SKILL_PATH).toBe('.claude/skills/rogo-verdict/SKILL.md');
  });

  // harness-session-modes Phase 4 — the skill is the command under a skill's
  // frontmatter; the body a developer follows is byte-identical.
  it('the skill body is the command body, under skill frontmatter', () => {
    const skill = devVerdictSkill(CR_BRANCH, 'http://localhost:4500/api/x/reconcile');
    const command = devVerdictCommand(CR_BRANCH, 'http://localhost:4500/api/x/reconcile');
    expect(skill.startsWith('---\nname: rogo-verdict\ndescription:')).toBe(true);
    expect(bodyAfterFrontmatter(skill)).toBe(bodyAfterFrontmatter(command));
  });

  // The launcher owns the tooling: Claude Code's dev worktree gets the skill.
  it('the Claude Code launcher provisions exactly the skill', () => {
    const files = new ClaudeUserSessionLauncher().toolingFiles({ crBranch: CR_BRANCH });
    expect(files.map((f) => f.relPath)).toEqual([ROGO_VERDICT_SKILL_PATH]);
    expect(files[0]?.content).toBe(devVerdictSkill(CR_BRANCH));
  });
});

// `/rogo-start` — the orientation half.
//
// `current-ticket.json` is written when the workspace is opened from the UI and
// never again, so it names finished work the moment the developer delivers. A
// dev who opened round 2 of an L3 review, delivered it, and ran `/rogo-start`
// again was told "this step is already delivered" — true of the step the file
// named, and useless about the one actually owed. The skill has to check the
// file against the live pending list rather than trust it.
const FACTS: StepBriefFacts = {
  ticketId: 'tkt-1',
  crId: 'cr-1',
  crNumber: 8,
  crSlug: 'payments',
  crTitle: 'Record payments against invoices',
  activityType: 'design_review_l3',
  activityLabel: 'Design Review L3',
  stepKey: 'step-gate/cycle-2',
  crBranch: CR_BRANCH,
};
const TICKETS_URL = 'http://localhost:4500/api/change-requests/cr-1/tickets/open';

describe('devStartSkill', () => {
  it('checks the ticket against the live pending list, not on its own word', () => {
    const skill = devStartSkill(FACTS, TICKETS_URL);
    expect(skill).toContain(TICKETS_URL);
    expect(skill).toContain(ROGO_CURRENT_TICKET_PATH);
    // The three outcomes a stale file actually produces.
    expect(skill).toContain('exactly ONE ticket');
    expect(skill).toContain('SEVERAL');
    expect(skill).toContain('empty');
  });

  it('never tells the reader to stop when the JSON is stale — that was the bug', () => {
    const skill = devStartSkill(FACTS, TICKETS_URL);
    expect(skill).toContain('Ordinary, not an error');
    expect(skill).not.toContain('Do not work a resolved step.');
  });

  it('says so plainly when there is no API to check against', () => {
    const skill = devStartSkill(FACTS);
    expect(skill).toContain('ask the operator which step is live');
    expect(skill).not.toContain('curl -fsS');
  });

  it('is provisioned with the ticket JSON and the start skill when a step is known', () => {
    const paths = devVerdictSkillFiles(CR_BRANCH, undefined, FACTS, TICKETS_URL).map(
      (f) => f.relPath,
    );
    expect(paths).toContain(ROGO_START_SKILL_PATH);
    expect(paths).toContain(ROGO_CURRENT_TICKET_PATH);
  });

  it('the launcher passes the tickets URL through', () => {
    const files = new ClaudeUserSessionLauncher().toolingFiles({
      crBranch: CR_BRANCH,
      step: FACTS,
      openTicketsUrl: TICKETS_URL,
    });
    const start = files.find((f) => f.relPath === ROGO_START_SKILL_PATH);
    expect(start?.content).toContain(TICKETS_URL);
  });
});

// Everything after the closing `---` of the frontmatter.
function bodyAfterFrontmatter(text: string): string {
  return text.slice(text.indexOf('\n---\n', 4));
}
