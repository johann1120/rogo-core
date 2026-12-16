// The checks' run tools (model-step-tools Phase 6): `run_check`, `check_status`, `check_results`,
// `check_environment` and `base_checks`. Presentation only — the name, the input shape, the
// description and one call into the run-bound check owner (`core/verification/check-runs.ts`),
// which resolves the request (`check-requests.ts`), runs it in the background and holds the tree.

import { z } from 'zod';
import { crRunTool } from '../../core/run-tools/run-facts.js';
import { CHECK_KINDS, MAX_CHECK_FILES } from '../../core/verification/check-requests.js';
import { checkCallWaitMs } from '../../core/verification/check-runs.js';

const CHECK_ID = z.string().min(1).max(40);

export const runCheckTool = crRunTool({
  name: 'run_check',
  description:
    "Have Rogo run one of the repository's checks in this worktree and read its result — you " +
    'never compose a command. `check`: `completion` (the whole set the submit runs; a pass on an ' +
    "unchanged tree is reused by the submit), `typecheck` (after the repository's preparation; " +
    '`package` for one workspace package folder), `prepare` (code generation and builds alone), ' +
    '`lint` (the whole repository, or `files`), `test`, `spec` (the spec `files` you name) or ' +
    '`stage` (one gate stage by `stage` name). A check that outlasts this call goes on in the ' +
    'background: it answers with an id for `check_status`, and edits through Rogo wait until it ' +
    'ends. A partial run (one spec, one package, some files) is information only.',
  inputShape: {
    check: z.enum(CHECK_KINDS),
    files: z.array(z.string().min(1).max(300)).max(MAX_CHECK_FILES).optional(),
    package: z.string().min(1).max(300).optional(),
    stage: z.string().min(1).max(100).optional(),
  },
  needs: ['checks'],
  bind: (facts) => async (input, ctx) => {
    const files = input['files'];
    return await facts.checks.run(
      {
        check: input['check'] as (typeof CHECK_KINDS)[number],
        ...(Array.isArray(files) && { files: files.map(String) }),
        ...(typeof input['package'] === 'string' && { package: input['package'] }),
        ...(typeof input['stage'] === 'string' && { stage: input['stage'] }),
      },
      checkCallWaitMs(ctx.callCeilingMs),
    );
  },
});

export const checkStatusTool = crRunTool({
  name: 'check_status',
  description:
    'A check `run_check` started, by its id: waits for it to end within this call, then answers ' +
    'its state (running, passed, failed, skipped, unavailable, tree_changed, aborted) and result. ' +
    'Still running: call it again later — it waits on its own, so do not call it in a loop.',
  inputShape: { id: CHECK_ID },
  needs: ['checks'],
  bind: (facts) => async (input, ctx) =>
    await facts.checks.status(String(input['id']), checkCallWaitMs(ctx.callCeilingMs)),
});

export const checkResultsTool = crRunTool({
  name: 'check_results',
  description:
    "Rogo's last check in this run as data, or one by `id` — the submit's own completion check " +
    'included: each command passed, failed (its exit), timed out, not run or failed on the ' +
    'environment, its failing tests named and its output tail with colour codes stripped; ' +
    '`tree_changed` when the tree changed while it ran (reported, never reused).',
  inputShape: { id: CHECK_ID.optional() },
  needs: ['checks'],
  bind: (facts) => (input) =>
    Promise.resolve(
      facts.checks.results(typeof input['id'] === 'string' ? input['id'] : undefined),
    ),
});

export const checkEnvironmentTool = crRunTool({
  name: 'check_environment',
  description:
    'What this sandbox has for checks: its platform, node_modules and the platform they were ' +
    'installed for, the tools on its PATH, the services it reaches, the limit each command is ' +
    'held to and how long one call waits — and the checks this repository offers by name (its ' +
    'gate stages, its preparation, its file commands). Runs nothing.',
  inputShape: {},
  needs: ['checks'],
  bind: (facts) => async (_input, ctx) =>
    await facts.checks.environment(checkCallWaitMs(ctx.callCeilingMs)),
});

export const baseChecksTool = crRunTool({
  name: 'base_checks',
  description:
    "What the repository's checks found on this change request's base before any code was " +
    'written (passed, red with each failing check, unavailable, running, not run) — and, for ' +
    'the last check you ran, which failing commands already failed on the base (the red is the ' +
    "base's) and which passed there (the red is the change's).",
  inputShape: {},
  needs: ['checks'],
  bind: (facts) => async () => await facts.checks.baseChecks(),
});
