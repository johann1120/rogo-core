---
id: rule.harness-config-per-run
title: A harness's native configuration is written per run, never tracked or mounted
description: No harness settings, profile or patch file is committed to this repo or bind-mounted into a container; the adapter writes what one run needs into that run's temp directory.
kind: rule
status: active
concerns: [architecture, boundaries, secrets, state]
activities:
  designer: >
    Express a new per-box value as ROGO_PROVIDER_<ID>_URL / _KEY or the harness's own
    credential variable, never as a file. If a harness needs a document to run, say which
    launch profile writes it and from which port parameters.
  coder: >
    Build the harness's native form in the launch profile's files(run) from the execution
    profile, the Providers map and the run's cwd, write it under run.tmpDir, and let the
    shared client remove the directory. Read no ROGO_PROVIDER_* variable outside
    models/core/domain/providers/route.ts.
  reviewer: >
    Reject a tracked harness settings, profile or patch file, a compose mount of one, a
    Dockerfile block that copies one, or a deploy preflight that checks one; cite the file.
functionalAreas: [harnesses, agents, traces]
paths:
  - apps/api/src/agent-execution/infrastructure/agents
  - harness-runtimes
  - docker-compose.yml
  - docker-compose.prod.yml
  - docker-compose.e2e.yml
  - apps/api/Dockerfile
  - apps/api/Dockerfile.dev
  - _rogo/deploy.sh
  - apps/api/src/models/infrastructure/agents
  - apps/api/src/change-requests/infrastructure/agents
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Move the values into ROGO_PROVIDER_* env and build the harness's file in the launch profile's files(run), under the run's temp directory.
denyHint: A harness configuration file is tracked, mounted or copied into an image; name the file.
examples:
  good:
    - apps/api/src/models/core/domain/providers/route.ts
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.ts
owner: platform
---

## Statement

A harness's native configuration is built per run into that run's temp directory from the
execution profile, the `Providers` map and the run's cwd, and no such file is tracked in
this repo, bind-mounted into a container or edited in place.

## Why

A harness's native configuration format is the harness's, not Rogo's. The moment one is
committed it becomes a thing every environment has to carry: a host folder the deploy has
to locate, a mount over a file the image already holds byte-identical, a preflight that
fails a production deploy on a path that moved, and two symlinks somebody added to get the
deploy through. That happened. Per-box values — which endpoint, whose key — are environment
like every other per-box value, and a run's document is derived, so there is nothing to
drift and nothing to mount.

Credentials follow the same line: the adapter strips every `ROGO_PROVIDER_*_KEY` from the
child's environment and sets back exactly the one the run's route names, so a run can never
pick a credential by precedence.

## Examples

### Do

`files(run)` returning the run's patch; `ROGO_PROVIDER_OLLAMA_URL` in the box's `.env`;
`readProviders()` called once in the composition root.

### Don't

A `settings.yaml` in the repo; `- ${DSH_CONFIG_DIR}/settings.yaml:/dsh/settings.yaml` in a
compose file; a `COPY` of a harness config into a Dockerfile; a deploy preflight on a
harness file.
