---
id: rule.harness-state-under-data-dir
title: A harness keeps what must survive in its data folder
description: The only harness state that outlives a container is what resume needs, under $DATA_DIR/harness/<id>/; nothing else on a box, in compose or in the deploy exists because of a harness.
kind: rule
status: active
concerns: [state, architecture, boundaries]
activities:
  designer: >
    Say where a new piece of harness state lives. If it must survive a container
    recreation, it is under $DATA_DIR/harness/<id>/ and named in the design; if it does
    not, it stays in the container and the design says so.
  coder: >
    Point the harness at its state directory through the launch profile's stateDir(dataDir)
    and set it by the run's own configuration or environment. Add no volume, no mount and
    no operator variable for it.
  reviewer: >
    Reject harness state written outside $DATA_DIR/harness/<id>/, a new mount or volume
    added for a harness, or a host path a deploy has to create; cite the file.
functionalAreas: [harnesses, agents, traces]
paths:
  - apps/api/src/agent-execution/infrastructure/agents
  - harness-runtimes
  - docker-compose.yml
  - docker-compose.prod.yml
  - docker-compose.e2e.yml
  - _rogo/deploy.sh
  - apps/api/src/models/infrastructure/agents
  - apps/api/src/change-requests/infrastructure/agents
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Point the harness at stateDir(dataDir) — $DATA_DIR/harness/<id>/ — which is already mounted for the api and the worker.
denyHint: Harness state is written outside $DATA_DIR/harness/<id>/, or a mount was added for it; name the path.
examples:
  good:
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.ts
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.ts
owner: platform
---

## Statement

Everything a harness keeps across a container recreation lives under
`$DATA_DIR/harness/<id>/` and is only what resume needs; everything else it writes stays
inside the container.

## Why

The data directory is already mounted for the api and the worker, so honouring this costs
no mount, no volume, no host folder and no deploy step, and a recreated container can still
resume a parked session. The alternative is what dsh had: a host folder with a session
store inside it, three bind mounts per service in two compose files, four operator
variables and a deploy preflight — all of it invisible until the day a box did not have the
folder.

"Only what resume needs" is the second half of the rule. A harness's caches, throwaway
home, credentials file and anonymous id are not Rogo's state; putting them in the data
directory makes the volume grow for no reader.

## Examples

### Do

`stateDir(dataDir)` returning `<dataDir>/harness/dsh`, set into the run's patch;
`CLAUDE_CONFIG_DIR=<dataDir>/harness/claude_code`.

### Don't

A session store under the runtime folder; a `$DATA_ROOT/dsh` the deploy has to create; a
new named volume for a harness cache.
