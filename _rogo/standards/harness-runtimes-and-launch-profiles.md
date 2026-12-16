---
id: std.harness-runtimes-and-launch-profiles
title: Harness runtimes and launch profiles
description: How a harness runtime folder is pinned, installed, found and bumped, and the conventions a launch profile follows for args, env, per-run files, config options and tool names.
kind: standard
status: active
concerns: [conventions, dependencies, architecture, state, testing]
activities:
  detailed_design: >
    When a design adds a harness, bumps a runtime or changes how one is launched, name the
    launch profile file it lands in and, for a bump, give it its own steps (item 6). A deviation
    is named in the design with its reason. The other conventions are the code's, judged against
    the diff.
  planner: >
    Give a runtime pin or bump its own step — the manifest, the lockfile, harnesses:verify
    and the image rebuild — and put the launch profile after the shared ACP pieces it uses.
  coder: >
    Follow them when writing or changing a runtime folder or a launch profile. Anything
    that takes another road — a postinstall, a level-counted path, a shared lockfile, a
    network call at install time — is a deviation to call out in the change.
  reviewer: >
    Attest each Convention by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check a runtime folder and a launch profile follow these conventions; a deviation with no
    stated reason is a revise. A network call in install.sh, a counted path or a pin that is not
    exact is a rejection.
  code_review_l2: *code-review
  code_review_l3: *code-review
# The high-level design names no files: what this document asks of a design is the
# detailed design's (`detailed_design:`), the rest is judged against the diff (`coder:`, the
# code review keys). The architect's concerns overlap it, so it is excluded by name.
excludeActivities: [solution_architect]
functionalAreas: [harnesses, agents, traces]
paths:
  - harness-runtimes
  - apps/api/src/agent-execution/infrastructure/agents
  - scripts/harness-runtimes.sh
  - apps/api/src/models/infrastructure/agents
  - apps/api/src/change-requests/infrastructure/agents
severity: advisory
delivery: summary
examples:
  good:
    - harness-runtimes/README.md
    - harness-runtimes/dsh/install.sh
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.ts
    - apps/api/src/agent-execution/infrastructure/agents/harness-root.ts
owner: platform
---

## Summary

A runtime folder is a pin: its own pnpm workspace, its own lockfile, its own `allowBuilds`,
installed by one generic command and never imported or mounted. A launch profile is the
small object that says how that runtime is spawned for one run: the binary, the args, the
environment, the files written under the run's temp directory, the config options carrying
model and effort, the tool-name map, and which capability-gated calls the agent declares.
Everything else — the session, the permission round-trip, cancel, resume, the usage fold —
is `harnesses/acp/` and is written once.

## Conventions

1. [code] **A runtime folder pins one exact version.** It holds the runtime's own package files, and
   its dependency is pinned exactly.
   - `harness-runtimes/<id>/` holds `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`,
     optionally `install.sh` and a `.gitignore` for whatever the runtime writes at boot.
   - The dependency is pinned to an exact version — no range, no alias.
2. [code] **Its own workspace, deliberately.** A harness's dependencies never mix with the api's, so
   a bump is a deliberate edit to one folder — the intended review point.
   - The repo workspace globs `apps/*` and `packages/*`; a harness's tree never enters the
     api's dependency graph or lockfile.
   - Native builds it needs are listed in its own `pnpm-workspace.yaml` `allowBuilds`.
   - No root pnpm policy reaches across the boundary.
3. [code] **The install script does only what install cannot.** It reaches no network, no provider
   and no credential.
   - `install.sh` is for what `pnpm install` cannot do.
   - An install-time smoke that can fail on a flaky route makes `docker build` flaky.
   - dsh's is one `--dump-config` dry boot of its shipped `acp` profile.
4. [code] **Two commands, not an automatic install hook.** One command checks the pin quickly inside
   the quick gate; the other installs, and is only ever called on purpose.
   - Not a `postinstall`.
   - `pnpm harnesses:verify` is `--frozen-lockfile --lockfile-only` — sub-second, no network —
     and runs inside `pnpm check`.
   - `pnpm harnesses:install` is explicit, called by the image's generic stage and once per
     host-run checkout.
   - A `postinstall` would build `node-pty` and `koffi` in the web image and on every
     developer and CI install, because both Dockerfiles run a root install before any source
     is copied.
5. [code] **The runtime is found by a marker walk.** The code walks up from its own file to the
   runtimes folder, never a counted number of levels.
   - `harnessDir(id)` and `assertHarnessInstalled(id, bin)` in
     `agent-execution/infrastructure/agents/harness-root.ts` walk up from the module's own file
     for the `harness-runtimes/` directory.
   - Never a level count: the file sits six directories below the repo root in a checkout and
     seven below `/app` in the image.
   - The walk stops at the filesystem root and throws naming every directory it tried.
   - `harnessDir` may be asked at boot; `assertHarnessInstalled` is asked on the spawn path
     only.
6. [design] **A bump is its own change.** A new version goes through its own steps, ending at the
   release gate.
   - The steps: new version, new lockfile, `pnpm harnesses:verify`, an image rebuild,
     `pnpm harness:smoke -- --harness <id>`, then the release gate.
   - If a bump breaks the ACP boundary, the answer is to stay on the pin and treat the bump as
     its own spike.

### The launch profile

7. **One file per harness.** A harness's launch profile is one file, with its user-session
   launcher beside it and nothing else.
   - The file is `harnesses/<id>/launch-profile.ts`, implementing `LaunchProfile` from
     `harnesses/acp/launch-profile.ts`.
8. [code] **A missing runtime fails at spawn, naming the fix.** The profile throws naming the
   install command when the runtime is not installed.
   - It is `command()` that throws.
   - It is called on the spawn path, so a script that never spawns a harness needs no install.
9. [code] **The profile builds the whole child environment.** The parent's environment is not
   inherited: the profile decides what leaks through.
   - `env(run, parent)` returns the child's complete environment.
   - Every `ROGO_PROVIDER_*_KEY` is stripped and exactly the one the run's route names is set
     back.
10. [code] **Per-run files live in the run's temp folder.** Nothing is edited in place and nothing
    outlives the run but the session store.
    - `files(run)` writes under `run.tmpDir`, which the shared client removes after the run.
11. [code] **Model and effort travel as config options.** An option the agent does not advertise is
    skipped with a log line, never a failure.
    - `configOptions(run)` carries model and effort as `session/set_config_option` ids.
    - A route that declares no effort levels simply has no `reasoning_effort`.
12. [code] **Tool names map onto the shared vocabulary.** The harness's built-in names are renamed to
    the contract's, so the labels and categories the UI already renders keep working.
    - `toolNames` maps them onto the contract vocabulary (`bash` → `Bash`).
    - Unknown names pass through; `mcp__*` names are already the contract's.
13. [code] **Resume and close say what the agent declares.** They state what the agent declares, not
    what would be convenient.
    - The fields are `resume` and `close`.
    - A session resumes only on the same worktree; dsh refuses `resume` at another cwd.
14. **State lives in the harness's own data folder.** The profile names its state folder and
    the route its tokens came through.
    - `stateDir(dataDir)` returns `<dataDir>/harness/<id>`.
    - `provider` names the route the tokens came through, or null when the harness owns its
      model access.

### Testing

15. [code] **Shared session behaviour is tested against a fake agent.** New shared behaviour gets a
    case in that spec, in `pnpm check`, not only on the rig.
    - The `AcpSession` spec runs against the scripted fake ACP agent in
      `apps/api/test/_helpers/acp/FakeAcpAgent.ts`.
    - The fake is the SDK's own agent and client ends over a duplex stream, with MCP calls
      really going over HTTP to the mounted tool host.
16. [code] **A runtime folder has nothing of its own to test.** It is a pin; `harnesses:verify` is its
    whole static gate.
17. [code] **One real run comes before the release gate.** `pnpm harness:smoke -- --harness <id>` is
    that run.

## Rationale

The split between `verify` and `install` and the refusal of a `postinstall` are all one
idea: a harness must be cheap for everyone who is not working on it. A developer running
`pnpm install` should not build `koffi`; `pnpm check` should still catch a pin that does not
resolve. The marker walk is the same idea applied to paths — a derived path that differs
between a checkout and an image is the failure class that broke a production deploy once
already.
