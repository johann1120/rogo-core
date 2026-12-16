// Node-app extras — used ON TOP of @rogo/eslint-config/base.

import boundaries from 'eslint-plugin-boundaries';
import nodePlugin from 'eslint-plugin-n';

/** @type {import('eslint').Linter.Config[]} */
export default [
  nodePlugin.configs['flat/recommended-module'],
  {
    rules: {
      // process.exit() is legitimate in server bootstrap + bootstrap-failure paths.
      'n/no-process-exit': 'off',
      'unicorn/no-process-exit': 'off',
      // n incorrectly reads the engines.node minimum (>=24) as 16; disable the
      // experimental-features check until that's resolved upstream.
      'n/no-unsupported-features/node-builtins': 'off',
      'n/no-unsupported-features/es-syntax': 'off',
    },
  },

  // Fakes implement async port interfaces but their bodies are synchronous —
  // the `async` keyword is required to satisfy the interface return type.
  {
    files: [
      'apps/api/src/*/core/ports/__fakes__/**/*.ts',
      'apps/api/src/*/core/*/ports/__fakes__/**/*.ts',
    ],
    rules: {
      '@typescript-eslint/require-await': 'off',
    },
  },

  // Hex-architecture boundary, inside every domain (apps/api/src/<domain>/<ring>/):
  // core/** depends only on itself + 3rd-party libs. features/** may pull ports
  // out of core but never reach infrastructure directly; infrastructure/** is
  // the only place Prisma lives.
  {
    files: ['apps/api/src/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'boundaries/elements': [
        // The domain layout: apps/api/src/<domain>/<ring>/ (_plans/domain-refactor). The
        // platform folders that are in no ring (middleware, health, mcp, otel) are listed first,
        // first match wins. The two composition roots outside every domain belong to their ring:
        // the router mount (features/index.ts) and the composition root (infrastructure/wiring.ts).
        { type: 'middleware', pattern: ['apps/api/src/platform/features/middleware/**'] },
        {
          type: 'app',
          pattern: ['apps/api/src/*.ts', 'apps/api/src/platform/features/health/**'],
        },
        {
          type: 'loose',
          pattern: [
            'apps/api/src/platform/features/mcp/**',
            'apps/api/src/platform/infrastructure/otel/**',
          ],
        },
        { type: 'core', pattern: ['apps/api/src/*/core/**'] },
        {
          type: 'features',
          pattern: ['apps/api/src/features/index.ts', 'apps/api/src/*/features/**'],
        },
        {
          type: 'infrastructure',
          pattern: ['apps/api/src/infrastructure/wiring.ts', 'apps/api/src/*/infrastructure/**'],
        },
      ],
      'boundaries/include': ['apps/api/src/**/*.ts'],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          rules: [
            {
              from: [['core']],
              disallow: [['features'], ['infrastructure']],
              message: 'core/** must not import from features/** or infrastructure/**',
            },
            {
              from: [['features']],
              disallow: [['infrastructure']],
              message: 'features/** must reach infrastructure only via core/ports',
            },
          ],
        },
      ],
    },
  },

  // Express handlers receive `req.body` / `req.query` typed as `any`; the
  // `validate()` middleware enforces the actual shape, so the unsafe-argument
  // diagnostics here are noise.
  {
    files: ['apps/api/src/*/features/**/*.routes.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },

  // Prisma may only be imported from infrastructure/** (and the seed script).
  {
    files: [
      'apps/api/src/*/core/**/*.ts',
      'apps/api/src/*/features/**/*.ts',
      'apps/api/src/features/index.ts',
      'apps/api/src/platform/features/middleware/**/*.ts',
      'apps/api/src/platform/features/health/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@prisma/client',
              message: 'Prisma is an infrastructure detail. Use a port from core/ports instead.',
            },
            {
              name: '@prisma/adapter-pg',
              message: 'Adapter wiring lives in infrastructure/wiring.ts only.',
            },
          ],
        },
      ],
    },
  },

  // Workflow determinism boundary (P5-D17). Temporal workflow code must NOT
  // touch Prisma, ports, env, async_hooks, the logger ALS frame, or zod
  // as values. Type-only imports (e.g. `import type * as A from
  // '../activities/index.js'`) are erased by tsc before the worker bundles
  // workflow code, so they're allowed via `allowTypeImports`.
  {
    files: ['apps/api/src/*/infrastructure/temporal/workflows/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/core/ports/**'],
              message: 'Workflows must not call ports. Use proxyActivities() instead.',
              allowTypeImports: true,
            },
            {
              group: ['**/logger.js', '**/logger.ts'],
              message: 'Workflows must not import the logger ALS frame.',
            },
            {
              group: ['**/env.js', '**/env.ts'],
              message: 'Workflows must not import env — workflow inputs are deterministic.',
            },
          ],
          paths: [
            {
              name: '@prisma/client',
              message: 'Workflows must not import Prisma.',
              allowTypeImports: true,
            },
            { name: 'node:async_hooks', message: 'Workflows must not import async_hooks.' },
            { name: 'zod', message: 'Workflows must not import zod (use the loader activity).' },
            {
              name: 'ioredis',
              message: 'Workflows must not import infrastructure libs.',
            },
          ],
        },
      ],
    },
  },
];
