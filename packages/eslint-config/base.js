// Base ESLint flat config for Rogo MVP.
//
// Owns rules Biome does NOT cover:
//   - typescript-eslint type-checked rules (strict + stylistic)
//   - eslint-plugin-security (OWASP-flavored)
//   - eslint-plugin-sonarjs (cognitive complexity, duplicates)
//   - eslint-plugin-unicorn (broad correctness; tuned)
//   - eslint-plugin-import-x (resolver-aware import rules; Biome handles ordering)
//
// Everything Biome already enforces (formatting, import sort, `no-unused-vars`,
// `noExplicitAny`, etc.) is disabled here by name to avoid duplicate diagnostics.

import js from '@eslint/js';
import security from 'eslint-plugin-security';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import tseslint from 'typescript-eslint';

// NB: eslint-plugin-import-x is intentionally omitted — Biome's `project: all`
// domain handles cycle detection (`noImportCycles`), unresolved imports,
// undeclared dependencies, and import extensions. Avoids resolver conflicts.

/** @type {import('eslint').Linter.Config[]} */
export default [
  // Ignore patterns mirror biome.json — keep in sync.
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
      '**/coverage/**',
      '**/__generated__/**',
      '**/*.gen.ts',
      '**/*.d.ts',
    ],
  },

  // ESLint core recommendations — applies to JS/TS alike.
  // `files:` must be explicit; flat config silently skips .ts/.tsx otherwise.
  {
    files: ['**/*.{js,jsx,ts,tsx,mjs,cjs}'],
    ...js.configs.recommended,
  },

  // typescript-eslint: strict-type-checked + stylistic-type-checked.
  // Strict includes `no-base-to-string`, `no-mixed-enums`,
  // `no-meaningless-void-operator`, `prefer-reduce-type-parameter`, etc.
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,

  // Project-service: ties into TypeScript's own project service. No per-workspace
  // tsconfig wiring needed — works natively in monorepos.
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Plain JS/MJS/CJS files (config files, scripts) aren't in any tsconfig —
  // disable type-checked rules to avoid "rule requires type info" errors.
  {
    files: ['**/*.{js,mjs,cjs}'],
    ...tseslint.configs.disableTypeChecked,
  },

  // Security plugin (OWASP-flavored — eval, child_process, regex DoS).
  security.configs.recommended,

  // SonarJS — cognitive complexity caps + duplicate-code detection.
  sonarjs.configs.recommended,

  // Unicorn — broad correctness. Disable known-noisy / idiomatic-TS-incompatible.
  unicorn.configs.recommended,
  {
    rules: {
      'unicorn/no-null': 'off',
      'unicorn/prevent-abbreviations': 'off',
      'unicorn/no-array-reduce': 'off',
      'unicorn/no-array-for-each': 'off',
      'unicorn/filename-case': 'off', // camelCase + Pascal both acceptable in TS
    },
  },

  // Dedup with Biome: every rule Biome already enforces is disabled by name here.
  {
    rules: {
      // Formatting is Biome's domain entirely
      'no-extra-semi': 'off',
      'no-mixed-spaces-and-tabs': 'off',
      'no-irregular-whitespace': 'off',
      // Biome owns these via `recommended`
      'no-unused-vars': 'off',
      'no-undef': 'off', // typescript handles this
      'no-redeclare': 'off',
      'no-empty': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // CLI scripts (seed, migrations) — console is the intended output.
  {
    files: ['**/prisma/seed.ts', '**/prisma/migrations/**', '**/scripts/**'],
    rules: {
      'no-console': 'off',
    },
  },

  // Test files — relax type-checked rules that interfere with mocking, and
  // stylistic rules that add friction without value in tests.
  {
    files: ['**/*.{test,spec}.{ts,tsx}', '**/test/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      'unicorn/no-await-expression-member': 'off',
      'unicorn/catch-error-name': 'off',
      'sonarjs/no-duplicate-string': 'off',
      'sonarjs/no-os-command-from-path': 'off',
    },
  },
];
