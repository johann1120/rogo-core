# Production image for api + worker (production-deploy.md Phase 1). Same
# entrypoint and DSH_HOME layout as Dockerfile.dev; the difference is no bind
# mounts — source is COPYed in and compiled — and the runtime CMD runs the
# built output instead of `tsx watch`.
#
# devDependencies stay in the runtime stage on purpose: docker-entrypoint.sh
# runs `pnpm exec prisma migrate deploy/generate` and `tsx prisma/seed.ts`,
# and `compose exec api pnpm exec tsx scripts/cr-test.ts`-style commands run
# straight off source — both need devDeps present, not just the compiled
# dist/.

FROM node:24.22.2-slim AS builder
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages ./packages
COPY apps/api/package.json ./apps/api/

# The pnpm store (and pnpm's metadata cache) live in a BuildKit cache mount, not
# in a layer. pnpm 11 reads its settings only from `pnpm_config_*`, and the
# variable is scoped to this RUN — never `ENV`, which would reach the worker
# and every agent's `pnpm install`. The id says who writes it: root, glibc.
# Web's mount is `pnpm-musl` and Dockerfile.dev's is `pnpm-node` (uid 1000):
# pnpm's side-effects cache is not keyed by libc, so a shared store would hand
# musl-built `@prisma/engines` output to a glibc install.
# `--filter @rogo/api...`: the api and the workspace packages it depends on,
# devDependencies included (see the header) — not the web's Next/React tree.
# apps/web/package.json is not in this image at all.
RUN --mount=type=cache,id=pnpm-glibc,target=/pnpm \
    sed -i '/^supportedArchitectures:/,$d' pnpm-workspace.yaml && \
    pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache \
    pnpm install --frozen-lockfile --filter @rogo/api...

RUN pnpm --filter @rogo/api-schemas build && pnpm --filter @rogo/audit-events build && pnpm --filter @rogo/site-api build

# Full source (no bind mount at runtime in prod or managed browser verification).
COPY _docs/prompts ./_docs/prompts
COPY apps/api/prisma ./apps/api/prisma
COPY apps/api/prisma.config.ts ./apps/api/
COPY apps/api/src ./apps/api/src
COPY apps/api/scripts ./apps/api/scripts
# tsconfig.json's `include` covers scripts/ AND test/ as one program — some
# scripts (eval-golden.ts) import fixtures from test/, so `tsc` needs the
# whole tree present to type-check, not just src/.
COPY apps/api/test ./apps/api/test
COPY apps/api/tsconfig.json ./apps/api/

RUN cd apps/api && pnpm exec prisma generate
RUN pnpm --filter @rogo/api build

# ── Harness runtimes — every folder under harness-runtimes/ (its README) ────
# Installed here in the builder, under the pnpm store cache, and carried into
# the runtime stage by the `COPY --from=builder … /app /app` below. The api
# finds the folder by walking up from its own file (harness-root.ts), so the
# image and a checkout resolve it the same way.
COPY scripts/harness-runtimes.sh ./scripts/harness-runtimes.sh
COPY harness-runtimes ./harness-runtimes
RUN --mount=type=cache,id=pnpm-glibc,target=/pnpm \
    pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache \
    scripts/harness-runtimes.sh install

FROM node:24.22.2-slim
WORKDIR /app

# git: SimpleGitService shells out for clone/worktree/branch ops.
# openssh-client: git-over-ssh (the preview-deploy target, future ssh remotes).
# curl: fetches the static docker CLI below.
RUN apt-get update && apt-get install -y --no-install-recommends \
      git openssh-client ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

# Browser execution is in the worker. The shared libraries are baked here; the
# browser root and the Chromium of the Playwright this repository locks are
# baked below, once /app (and its Playwright) is in the image.
COPY scripts/install-browser-dependencies.sh /usr/local/bin/install-browser-dependencies
RUN bash /usr/local/bin/install-browser-dependencies

# docker CLI (CLIENT ONLY, no daemon) — the same block Dockerfile.dev carries,
# for the same reason: preview-deploy's LOCAL variant
# (apps/api/scripts/preview/deploy-local.sh) starts the preview container by
# talking to a mounted docker socket, so the worker needs a `docker` binary.
# Without it the activity fails at final_review with "deploy command produced
# no PREVIEW_URL= line" — which is what the develop environment hit on its
# first full pipeline run, and what production would hit too, since it runs
# this same image.
#
# Having the binary grants nothing on its own: it is a client, and it can only
# reach a daemon on a stack that MOUNTS the socket. The develop and production
# workers mount it (docker-compose.develop.yml, docker-compose.prod.yml), for the
# leftover reaper and a governed repo's preview on the box.
#
# The static binary, not the apt package, so no second daemon or systemd unit
# comes along; arch-detected so the same Dockerfile builds on x86_64 and arm64.
ARG DOCKER_CLI_VERSION=27.3.1
RUN arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
         amd64) docker_arch=x86_64 ;; \
         arm64) docker_arch=aarch64 ;; \
         *) echo "unsupported arch: $arch" >&2; exit 1 ;; \
       esac \
    && curl -fsSL "https://download.docker.com/linux/static/stable/${docker_arch}/docker-${DOCKER_CLI_VERSION}.tgz" \
       | tar -xz -C /usr/local/bin --strip-components=1 docker/docker

# The compose and buildx CLI plugins: Rogo's Docker standard
# (_rogo/standards/docker-objects-in-a-change-request.md) tells an agent working a
# CR to use `docker buildx build` and `docker compose … down`, and a target repo's
# preview script may run either; `leftover-reaper-docker.e2e.spec.ts` builds a
# compose project. buildx is also what BuildKit cache mounts need.
# Static binaries from the projects' own releases, in the system plugin dir the
# docker CLI searches for every user. Inert where no socket is mounted, as above.
ARG DOCKER_COMPOSE_VERSION=2.39.2
ARG DOCKER_BUILDX_VERSION=0.26.1
RUN arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
         amd64) compose_arch=x86_64 ;; \
         arm64) compose_arch=aarch64 ;; \
         *) echo "unsupported arch: $arch" >&2; exit 1 ;; \
       esac \
    && mkdir -p /usr/local/lib/docker/cli-plugins \
    && curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-compose \
       "https://github.com/docker/compose/releases/download/v${DOCKER_COMPOSE_VERSION}/docker-compose-linux-${compose_arch}" \
    && curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-buildx \
       "https://github.com/docker/buildx/releases/download/v${DOCKER_BUILDX_VERSION}/buildx-v${DOCKER_BUILDX_VERSION}.linux-${arch}" \
    && chmod +x /usr/local/lib/docker/cli-plugins/docker-compose /usr/local/lib/docker/cli-plugins/docker-buildx

RUN corepack enable

# Owned by `node` as it is copied: a `chown -R` in a later layer would rewrite
# every file and store /app twice.
COPY --from=builder --chown=node:node /app /app
# For a person debugging inside the container (`dsh --profile rogo --dump-config`);
# the api spawns the binary by path and never uses this shim.
RUN printf '#!/bin/sh\nexec /app/harness-runtimes/dsh/node_modules/.bin/dsh "$@"\n' > /usr/local/bin/dsh \
    && chmod +x /usr/local/bin/dsh

COPY --chown=node:node --chmod=755 apps/api/docker-entrypoint.sh ./apps/api/docker-entrypoint.sh

# The browsers every check drives. The browser provisioner owns them
# (PlaywrightBrowserProvisioner, _plans/browser-provisioner-service.md): its root
# is PLAYWRIGHT_BROWSERS_PATH (browserRoot in that file), and before a run's
# checks it installs the revision the worktree's own Playwright needs when that
# revision is not there. Baking the locked one — with the workspace's own
# Playwright CLI, /app's @playwright/test, so no second version is fetched and
# the layer changes only with /app — means a fresh container is ready without a
# download. Without it a fresh worker had no Chromium for `pnpm run test` (prod
# CR-23). node-owned: the runner (as node) installs other revisions beside it.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN node /app/node_modules/@playwright/test/cli.js install chromium \
    && chown -R node:node /ms-playwright

# /app itself (WORKDIR made it, as root) is handed to `node`; everything under it
# arrived node-owned.
#
# No USER: the image starts as root, and docker-entrypoint.sh's step 0 makes the
# SOURCE_ROOT / DATA_DIR mountpoints node-owned from the container's own env, then
# drops to `node` (setpriv, util-linux, in the base image) for everything else —
# so the image carries no environment's paths and one image fits every
# environment (_plans/image-oriented-deploy.md, Phase 3). A `docker exec` without
# `-u node` is root in this image.
# Managed verification runs as node directly so docker-exec test helpers also
# write as node. Its fresh default data volume inherits these mountpoint owners;
# ordinary production still uses the root entrypoint for configured paths.
RUN chown node:node /app \
    && mkdir -p /data/rogo/source \
    && chown node:node /data/rogo /data/rogo/source

EXPOSE 4500
ENTRYPOINT ["/app/apps/api/docker-entrypoint.sh"]
CMD ["node", "apps/api/dist/src/index.js"]
