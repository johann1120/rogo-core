---
id: std.docker-objects-in-a-change-request
title: Docker objects in a change request
description: Any container, image, volume or network an agent creates while working a change request is named for the CR, labelled with its stack and CR, and removed before the step submits.
kind: standard
status: active
concerns: [conventions, naming, reliability, process]
activities:
  cr_intake: >
    When you start a container to look at the running app (a browser check, a quick web
    build), name it rogo-cr<N>-…, label it, and remove it before you submit the ticket.
  analyst: >
    Anything you start to reproduce or measure behaviour — a container, a built image, a
    volume — follows these rules and is gone before you submit.
  coder: >
    Name and label every Docker object you create while implementing, including a
    throwaway gate or build image, and remove what you started before submitting. Nothing
    you create is left for someone else to find.
  verifier: >
    A container or image you start to verify the change is named, labelled and removed
    before you submit, pass or fail.
  reviewer: >
    The same rules apply to whatever you start to check the change. A change that adds a
    script or compose file creating Docker objects without the rogo.* labels is a revise —
    except an image shared across CRs by a content tag, which belongs to no CR (see Conventions).
# Answered by how the code is written, which the high-level design does not say. It reaches
# the architect only through its concerns, so the architect is excluded by name; the
# detailed design still answers it.
excludeActivities: [solution_architect]
functionalAreas: []
paths: []
severity: advisory
delivery: summary
examples:
  good:
    - apps/api/scripts/preview/deploy-local.sh
    - apps/api/scripts/preview/stop-local.sh
owner: platform
---

## Summary

Every Rogo stack on a box shares one Docker daemon, and a name like `cr4-web` says nothing
about which stack or which change request made it. Objects nobody owns are never removed —
four of them once held 10 GB. So anything you create with Docker while working a change
request is **named** for the CR, **labelled** so Rogo's cleanup can prove whose it is, and
**removed** by you before you submit.

## Conventions

1. **Name it for its change request.** Every Docker object you create carries the CR number
   and its purpose in its name.
   - The form is `rogo-cr<N>-<purpose>`, where `<N>` is the CR number: `rogo-cr12-web-check`,
     `rogo-cr12-gate`.
   - Never a bare `web`, `test`, or `cr12-…`.
2. **Label it with its stack and change request.** Every way of creating an object carries
   the labels, in a command and in a compose file alike.
   - Where: on `docker run`, `docker build` / `docker buildx build`, `docker volume create`,
     `docker network create`, and under `labels:` (services, `build:`, volumes and networks)
     in any compose file.

   ```bash
   docker run -d --name "rogo-cr12-web-check" \
     --label "rogo.stack=$ROGO_STACK" \
     --label "rogo.cr=12" \
     --label "rogo.cr-id=<CR id>" --label "rogo.repo-id=<repository id>" \
     …
   ```

   - `rogo.stack` is **required** and is always `$ROGO_STACK` from your environment — never
     typed out, never another stack's.
   - `rogo.cr` is the CR number.
   - `rogo.cr-id` and `rogo.repo-id` are the CR's and the repository's ids. Set them when
     they are in front of you (in your environment or the ticket); leave them off when they
     are not.
   - Never guess or copy one from another CR — a wrong id makes the object someone else's.
3. **Remove what you started before you submit.** You remove it yourself, and you remove only
   what you started.
   - With `docker rm -f`, `docker rmi`, `docker volume rm`, `docker network rm`, or
     `docker compose -p <project> down --volumes --rmi local`.
   - Never remove an object by a name pattern.
   - Never touch an object without this stack's `rogo.stack` label.
4. **Scripts a change adds label the same way.** A script or compose file a change adds that
   creates Docker objects labels them the same way, reading the values from the environment
   Rogo gives it.
   - The worked examples: `apps/api/scripts/preview/deploy-local.sh` and `stop-local.sh`.
5. **The one exception: an image shared across CRs.** An image tagged by its content serves
   every CR built from the same inputs, so it carries no labels.
   - Tagged by its content means a hash over its build's inputs.
   - It carries no `rogo.*` labels: a per-CR label would make the CR that built it treat it as
     its leftover while another CR still runs it.
   - The script's own `stop` removes such an image once no container uses it.
   - The containers, volumes and networks that use it are labelled as above.

## Rationale

Ownership is recorded when an object is created and checked before it is removed; it is
never inferred from a name or a folder. Rogo's leftover cleanup removes only objects
labelled with its own stack and an ended CR's id, so an unlabelled object stays on the box
until a person finds it. Removing your own objects before submitting is the first line;
the labels are what make the cleanup safe when a step dies before it can.
