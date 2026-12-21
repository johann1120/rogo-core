# Production image for web (production-deploy.md Phase 1). Nothing
# environment-specific is baked in: every value — the browser-facing URLs
# (BROWSER_API_URL, BROWSER_GRAFANA_URL, read server-side through
# apps/web/src/env.ts), AUTH0_*, APP_BASE_URL, API_URL_INTERNAL — is read from
# process.env by `next start`, so one image serves every environment
# (_plans/image-oriented-deploy.md Phase 2). No `NEXT_PUBLIC_*`: `next build`
# would inline it into the bundle, and ESLint rejects reading one.
#
# Three stages. `builder` installs the web's whole tree (devDependencies
# included — Tailwind, PostCSS, TypeScript, the React compiler) and runs
# `next build`. `prod-deps` installs the web's production dependencies only.
# The runtime stage is those, plus the built `.next` and `@rogo/api-schemas`'
# `dist`, all node-owned as they are copied, and runs `next start` on them.
#
# Not Next's `output: 'standalone'`: its `server.js` sets NODE_ENV=production,
# and the AUTH_BYPASS guard (app/(authed)/layout.tsx) refuses to serve under
# production — which e2e, develop and the previews all need it to
# (_plans/box-disk-maintenance.md, decided 2026-10-14). `next start` takes
# NODE_ENV from the container's environment.

FROM node:24.22.2-alpine AS builder
WORKDIR /app

RUN corepack enable

# The workspace root, the web and the packages it depends on — not the api.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages ./packages
COPY apps/web/package.json ./apps/web/

# The pnpm store (and pnpm's metadata cache) live in a BuildKit cache mount, not
# in a layer. pnpm 11 reads its settings only from `pnpm_config_*`; the variable
# is scoped to this RUN, never `ENV`. `pnpm-musl`: this image is Alpine, and
# pnpm's side-effects cache is not keyed by libc, so the api's glibc stores
# (`pnpm-glibc`, `pnpm-node`) are separate mounts.
RUN --mount=type=cache,id=pnpm-musl,target=/pnpm \
    sed -i '/^supportedArchitectures:/,$d' pnpm-workspace.yaml && \
    pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache \
    pnpm install --frozen-lockfile --filter @rogo/web...

RUN pnpm --filter @rogo/api-schemas --filter @rogo/site-api build

COPY apps/web/app ./apps/web/app
COPY apps/web/src ./apps/web/src
COPY apps/web/proxy.ts ./apps/web/proxy.ts
COPY apps/web/next.config.mjs ./apps/web/next.config.mjs
COPY apps/web/postcss.config.mjs ./apps/web/postcss.config.mjs
COPY apps/web/tsconfig.json ./apps/web/tsconfig.json

# Next's build cache (`.next/cache`: the compiler's and Turbopack's) lives in
# a BuildKit cache mount, so a rebuild recompiles only what changed. One cache
# for every build on the box — develop and prod deploys — so
# `sharing=locked`: concurrent builds take turns rather than writing it at once
# (_plans/rogo-preview-cap-and-build.md 5.2). The mount is not in the layer,
# and the runtime stage copies `.next` without it.
RUN --mount=type=cache,id=next-web,target=/app/apps/web/.next/cache,sharing=locked \
    pnpm --filter @rogo/web build

# The web's production dependencies, in the workspace layout `pnpm --filter
# @rogo/web exec next start` runs from. Only manifests: every workspace
# package's, so the workspace graph resolves (`@rogo/typescript-config` is a
# devDependency the `--prod` install then skips) — a new package under
# packages/ needs its line here.
#
# `--ignore-scripts`: pnpm runs the workspace root's lifecycle scripts even in
# a filtered install, and the root's `prepare` is `husky`, a devDependency this
# install leaves out. The web's production dependencies need no script of
# their own: the only one among them is sharp's, which checks for the prebuilt
# binary its optional `@img/sharp-*` dependency already brought.
FROM node:24.22.2-alpine AS prod-deps
WORKDIR /app

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/api-schemas/package.json ./packages/api-schemas/
COPY packages/audit-events/package.json ./packages/audit-events/
COPY packages/site-api/package.json ./packages/site-api/
COPY packages/eslint-config/package.json ./packages/eslint-config/
COPY packages/typescript-config/package.json ./packages/typescript-config/
COPY apps/web/package.json ./apps/web/

RUN --mount=type=cache,id=pnpm-musl,target=/pnpm \
    sed -i '/^supportedArchitectures:/,$d' pnpm-workspace.yaml && \
    pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache \
    pnpm install --frozen-lockfile --prod --ignore-scripts --filter @rogo/web...

FROM node:24.22.2-alpine
WORKDIR /app

RUN corepack enable

# Owned by `node` as they are copied: a `chown -R` in a later layer would
# rewrite every file and store /app twice. /app itself (WORKDIR made it) is
# chowned on its own. No `public/` — the app has none.
COPY --from=prod-deps --chown=node:node /app /app
COPY --from=builder --chown=node:node /app/packages/api-schemas/dist ./packages/api-schemas/dist
COPY --from=builder --chown=node:node /app/packages/site-api/dist ./packages/site-api/dist
COPY --from=builder --chown=node:node /app/apps/web/.next ./apps/web/.next
COPY --from=builder --chown=node:node /app/apps/web/next.config.mjs ./apps/web/next.config.mjs
RUN chown node:node /app

USER node

EXPOSE 3500
CMD ["pnpm", "--filter", "@rogo/web", "exec", "next", "start", "-p", "3500"]
