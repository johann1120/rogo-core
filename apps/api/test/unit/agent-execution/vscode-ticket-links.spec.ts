// `deepLinksForTicket` — the two links side by side, and the null rules that
// DIFFER between them. The rule that matters most is the GitHub one: the web
// link needs a GitHub repo, the VS Code link does not.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  registerAgentService,
  resetAgentService,
} from '../../../src/agent-execution/core/ports/AgentService.port.js';
import {
  registerDevUnixAccountService,
  resetDevUnixAccountService,
} from '../../../src/agent-execution/core/ports/DevUnixAccountService.port.js';
import {
  registerEffectiveAgentResolver,
  resetEffectiveAgentResolver,
} from '../../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import {
  registerUserSessionLauncher,
  resetUserSessionLaunchers,
} from '../../../src/agent-execution/core/ports/UserSessionLauncher.port.js';
import { ClaudeUserSessionLauncher } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeUserSessionLauncher.js';
import { deepLinksForTicket } from '../../../src/change-requests/core/human-loop/ticket-deep-link.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { env } from '../../../src/env.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import type { Agent, Repository } from '../../../src/shared/core/domain/types.js';
import { FakeDevUnixAccountService } from '../../../src/shared/core/ports/__fakes__/FakeDevUnixAccountService.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';

const CR_ID = '00000000-0000-4000-8000-00000000c001';
// What the CR is called ON DISK — composed from the ticket's own crNumber and
// crSlug below, never from the id. The id names the row; the key names the
// directory (`_plans/repo-managment/folder-structure.md`).
const CR_KEY = 'cr-7-add-readme';

const ticket = {
  kind: 'user_session',
  activityType: 'cr_reviewer',
  crNumber: 7,
  crSlug: 'add-readme',
  activityRecordId: '00000000-0000-4000-8000-0000000ac001',
  stepKey: 'step-review/cycle-1',
  branch: 'feature/cr-7-add-readme',
  changeRequestId: CR_ID,
  repositoryId: '00000000-0000-4000-8000-00000000e001',
} as InteractiveTicketRow;

function stubRepo(overrides: Partial<Repository> = {}): void {
  const repo = {
    id: ticket.repositoryId,
    repoUrl: 'https://github.com/johann1120/rogo-mvp-test.git',
    clonePath: 'shyfox/rogo-mvp-test/_repos/rogo-mvp-test',
    ...overrides,
  } as Repository;
  registerRepositoryService({
    findById: (id: string) => Promise.resolve(id === repo.id ? repo : null),
  } as never);
}

// The web link is gated on the harness the ticket's activity resolves to
// (execution-profiles Phase 8). These stub the walk that answers that: an
// assignment → an agent row → its execution profile → its harness.
const AGENT_ID = '00000000-0000-4000-8000-00000000a001';

// `agent` is a partial Agent-shaped stub — harness/model/mode/etc. are the
// agent's own fields now (admin-ui-execution-and-defaults Phase 10), not a
// `configuration.profile` lookup. `null` simulates no assignment at all.
function stubAssignedAgent(agent: (Partial<Agent> & { configuration?: unknown }) | null): void {
  registerEffectiveAgentResolver({
    resolve: () => Promise.resolve(agent === null ? null : { assignment: { agentId: AGENT_ID } }),
  } as never);
  registerAgentService({
    findById: (id: string) =>
      Promise.resolve(
        id === AGENT_ID && agent !== null
          ? {
              id,
              name: 'a',
              type: 'model',
              harness: 'none',
              model: null,
              mode: null,
              effort: null,
              maxBudgetUsd: null,
              taskBudgetTokens: null,
              permissionMode: null,
              authMode: null,
              contextWindow: null,
              configuration: {},
              ...agent,
            }
          : null,
      ),
  } as never);
}

let accounts: FakeDevUnixAccountService;
const originalHost = env.ROGO_SSH_HOST;
const originalUser = env.ROGO_SSH_USER;

function setSshUser(v: string | undefined): void {
  (env as { ROGO_SSH_USER?: string | undefined }).ROGO_SSH_USER = v;
}

beforeEach(() => {
  accounts = new FakeDevUnixAccountService();
  registerDevUnixAccountService(accounts);
  stubRepo();
  // `env` is a frozen-ish parsed object; assign through for the test and
  // restore after, so no other spec sees a configured box.
  (env as { ROGO_SSH_HOST?: string | undefined }).ROGO_SSH_HOST = 'rogo-box.tail1bf17.ts.net';
  // Default to the multi-user path; the single-user tests opt in.
  setSshUser(undefined);
  registerUserSessionLauncher('claude_code', new ClaudeUserSessionLauncher());
  // The CR-aware resolver reads the told design depth off the triage output
  // (harness-session-modes D9); no output here means no depth, which is the
  // case every test in this file is about.
  registerPriorOutputReader(new FakePriorOutputReader());
  stubAssignedAgent({ mode: 'user_session', harness: 'claude_code', model: 'claude-sonnet-5' });
});

afterEach(() => {
  (env as { ROGO_SSH_HOST?: string | undefined }).ROGO_SSH_HOST = originalHost;
  setSshUser(originalUser);
  resetDevUnixAccountService();
  resetRepositoryService();
  resetEffectiveAgentResolver();
  resetAgentService();
  resetUserSessionLaunchers();
  resetPriorOutputReader();
});

describe('deepLinksForTicket', () => {
  // An auto-session is already hosted by Rogo; a claude.ai/code link beside it
  // is a second way to run the same step (harness-session-modes, review
  // Critical 3). The VS Code link is not gated the same way — a folder is a
  // folder — but the web one is `user_session` only.
  it('withholds the claude.ai/code link for an auto-session ticket', async () => {
    await accounts.set('auth0|abc', 'johann');
    const links = await deepLinksForTicket(
      { ...ticket, kind: 'auto_session' },
      { userId: 'auth0|abc' },
    );
    expect(links.web).toBeNull();
  });

  it('gives a mapped viewer both links, the VS Code one pointing at THEIR worktree', async () => {
    await accounts.set('auth0|abc', 'johann');
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|abc' });
    expect(links.web).toContain('https://claude.ai/code?');
    // Their own worktree — `cr-<crId>-<user>`, a sibling of Rogo's `cr-<crId>`,
    // never the same directory.
    // The account shapes the PATH, never the authority: the authority is
    // ROGO_SSH_HOST verbatim so the developer's own ~/.ssh/config owns the
    // user, the key and the port.
    expect(links.vscodeRemote).toBe(
      'vscode://vscode-remote/ssh-remote+rogo-box.tail1bf17.ts.net' +
        `${env.SOURCE_ROOT}/shyfox/rogo-mvp-test/_repos/rogo-mvp-test-worktrees/${CR_KEY}-johann`,
    );
  });

  // CR-8: the L3 code reviewer reported "no changes" while 441 lines of the
  // developer's work sat uncommitted in the CR worktree. Its private checkout
  // of the CR branch tip could not contain them — `phase_committer` is what
  // commits them and it runs AFTER the gate this review sits in.
  it('points a CODE review at the CR worktree, where the uncommitted code is', async () => {
    await accounts.set('auth0|abc', 'johann');
    const links = await deepLinksForTicket(
      { ...ticket, activityType: 'code_review_l3' },
      { userId: 'auth0|abc' },
    );
    expect(links.vscodeRemote).toBe(
      'vscode://vscode-remote/ssh-remote+rogo-box.tail1bf17.ts.net' +
        `${env.SOURCE_ROOT}/shyfox/rogo-mvp-test/_repos/rogo-mvp-test-worktrees/${CR_KEY}`,
    );
  });

  // Every level of the code review, not just the one that bit us.
  it.each([
    'code_review_l1',
    'code_review_l2',
    'code_review_l3',
  ])('%s opens the CR worktree, never the private one', async (activityType) => {
    await accounts.set('auth0|abc', 'johann');
    const links = await deepLinksForTicket({ ...ticket, activityType }, { userId: 'auth0|abc' });
    expect(links.vscodeRemote).not.toContain('-johann');
  });

  // The rule is declared per activity, not derived from role or stage:
  // `local_verification` sits in the same gate at the same point and is NOT a
  // code review, and a design review reads a committed document.
  it.each([
    'local_verification',
    'design_review_l3',
    'cr_reviewer',
  ])('%s keeps its own worktree — its subject is committed', async (activityType) => {
    await accounts.set('auth0|abc', 'johann');
    const links = await deepLinksForTicket({ ...ticket, activityType }, { userId: 'auth0|abc' });
    expect(links.vscodeRemote).toContain(`-worktrees/${CR_KEY}-johann`);
  });

  it('nulls the VS Code link for a viewer with no unix account — never a guessed one', async () => {
    // A guessed account would point the developer at somebody else's home dir.
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|unmapped' });
    expect(links.vscodeRemote).toBeNull();
    expect(links.web).not.toBeNull();
  });

  it('nulls the VS Code link when there is no viewer at all', async () => {
    await accounts.set('auth0|abc', 'johann');
    const links = await deepLinksForTicket(ticket, null);
    expect(links.vscodeRemote).toBeNull();
    expect(links.web).not.toBeNull();
  });

  it('nulls the VS Code link when no box hostname is configured', async () => {
    await accounts.set('auth0|abc', 'johann');
    (env as { ROGO_SSH_HOST?: string | undefined }).ROGO_SSH_HOST = undefined;
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|abc' });
    expect(links.vscodeRemote).toBeNull();
  });

  it('still gives a VS Code link for a NON-GitHub repo, where the web link is null', async () => {
    // The rule that must not be copied. The `file://` sample-repo fixture is
    // exactly the environment the e2e runs in — copying the GitHub rule would
    // null this forever and the e2e would pass for the wrong reason.
    await accounts.set('auth0|abc', 'johann');
    stubRepo({
      repoUrl: 'file:///data/fixtures/sample-repo.git',
      clonePath: 'fixtures/sample-repo',
    });
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|abc' });
    expect(links.web).toBeNull();
    expect(links.vscodeRemote).toContain('/fixtures/sample-repo-worktrees/cr-');
  });

  it('nulls both for a `human` kind ticket and for a ticket with no step folder', async () => {
    await accounts.set('auth0|abc', 'johann');
    const viewer = { userId: 'auth0|abc' };
    const human = { ...ticket, kind: 'human' } as InteractiveTicketRow;
    expect(await deepLinksForTicket(human, viewer)).toEqual({ web: null, vscodeRemote: null });
    const legacy = { ...ticket, stepKey: null } as InteractiveTicketRow;
    expect(await deepLinksForTicket(legacy, viewer)).toEqual({ web: null, vscodeRemote: null });
  });

  // ── ROGO_SSH_USER: the single-user box ─────────────────────────────────

  it('ROGO_SSH_USER gives a link with no mapping at all', async () => {
    // One human on the box: there is nobody to tell apart, so the table is
    // ceremony and the answer is always the same name.
    setSshUser('johann');
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|never-mapped' });
    // It reaches the link as the worktree's owner, not as the ssh user.
    expect(links.vscodeRemote).toContain(`${CR_KEY}-johann`);
    expect(links.vscodeRemote).toContain('ssh-remote+rogo-box.tail1bf17.ts.net');
  });

  it('ROGO_SSH_USER wins over a mapping that says otherwise', async () => {
    // Precedence has to be unambiguous: the provisioning route resolves the
    // account through the same helper, and a split decision would provision one
    // worktree while the link opened another.
    await accounts.set('auth0|abc', 'someone-else');
    setSshUser('johann');
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|abc' });
    expect(links.vscodeRemote).toContain(`${CR_KEY}-johann`);
    expect(links.vscodeRemote).not.toContain('someone-else');
  });

  it('ROGO_SSH_USER gives a link even with no viewer — a single-user box has one answer', async () => {
    setSshUser('johann');
    const links = await deepLinksForTicket(ticket, null);
    expect(links.vscodeRemote).toContain(`${CR_KEY}-johann`);
  });

  it('still needs a host: ROGO_SSH_USER alone yields nothing', async () => {
    setSshUser('johann');
    (env as { ROGO_SSH_HOST?: string | undefined }).ROGO_SSH_HOST = undefined;
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|abc' });
    expect(links.vscodeRemote).toBeNull();
  });

  it('nulls both when the repo row is gone, and the VS Code one when it has no clone root', async () => {
    await accounts.set('auth0|abc', 'johann');
    const viewer = { userId: 'auth0|abc' };
    registerRepositoryService({ findById: () => Promise.resolve(null) } as never);
    expect(await deepLinksForTicket(ticket, viewer)).toEqual({ web: null, vscodeRemote: null });

    stubRepo({ clonePath: null });
    const links = await deepLinksForTicket(ticket, viewer);
    expect(links.vscodeRemote).toBeNull();
    expect(links.web).not.toBeNull();
  });
});

// execution-profiles Phase 8 — `claude.ai/code` used to be emitted for EVERY
// interactive ticket, because the agent type could not say which harness would
// run it. It is Claude's hosted surface; handing it to a developer whose
// activity resolved elsewhere opens the wrong agent.
describe('the hosted web link is harness-gated', () => {
  it('emits it when the activity resolves to a Claude harness', async () => {
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|abc' });
    expect(links.web).toContain('https://claude.ai/code?');
  });

  it('withholds it for a harness with no hosted surface, keeping the folder link', async () => {
    await accounts.set('auth0|abc', 'johann');
    resetUserSessionLaunchers(); // no launcher registered = no hosted surface
    const links = await deepLinksForTicket(ticket, { userId: 'auth0|abc' });
    expect(links.web).toBeNull();
    // The VS Code link is NOT gated — a folder is a folder whatever the
    // developer starts in it (D3).
    expect(links.vscodeRemote).toContain('vscode://vscode-remote/');
  });

  // "We could not tell" must never read as "yes": a dead link is worse than no
  // link.
  it('withholds it when the activity has no assignment at all', async () => {
    stubAssignedAgent(null);
    expect((await deepLinksForTicket(ticket, { userId: 'auth0|abc' })).web).toBeNull();
  });

  it('withholds it when the agent config will not parse', async () => {
    // `configuration` accepts only `parameters` now — an unrecognized key
    // (however it got there) still fails loudly rather than being ignored.
    stubAssignedAgent({ configuration: { model: 'sonnet' } });
    expect((await deepLinksForTicket(ticket, { userId: 'auth0|abc' })).web).toBeNull();
  });

  it('withholds it for an agent that runs no model at all', async () => {
    stubAssignedAgent({ harness: 'none', model: null, mode: null });
    expect((await deepLinksForTicket(ticket, { userId: 'auth0|abc' })).web).toBeNull();
  });
});
