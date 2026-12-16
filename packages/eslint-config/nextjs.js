// Next.js extras — used ON TOP of @rogo/eslint-config/base.
// This module only contributes Next-specific rules; the consumer combines.

import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';

/** @type {import('eslint').Linter.Config[]} */
export default [
  // jsx-a11y exports as `flatConfigs` (plural).
  // Next 16's eslint-config-next does NOT bundle jsx-a11y.
  jsxA11y.flatConfigs.recommended,

  // Compiler-backed hook rules (rules-of-hooks, exhaustive-deps, refs,
  // set-state-in-effect, set-state-in-render, purity, static-components, …).
  reactHooks.configs.flat.recommended,

  // The web follows React's rules (_plans/initiatives-and-epics/detailed-design-stage1.md,
  // chunk 2, "React"): both hook rules are errors, so a wrong dependency list
  // fails the gate on its own, not only through --max-warnings 0.
  {
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },

  {
    settings: {
      next: { rootDir: 'apps/web/' },
    },
  },
];
