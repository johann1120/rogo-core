// The one kinds factory (_plans/cr-retro/run-retrospective-service.md, 2.4): the api's
// RunAnalysisService and the worker's ModelAnalyst are both built from `analysisKinds()`, so a
// kind `ask` accepts is one the worker answers.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { RUN_QUESTION_KIND } from '../../../src/run-insights/core/run-analysis/kinds/run-question.js';
import { analysisKinds } from '../../../src/run-insights/infrastructure/analysis-kinds.js';

const WIRING = fileURLToPath(new URL('../../../src/infrastructure/wiring.ts', import.meta.url));

describe('the analysis kinds', () => {
  it('the api and the worker are both built from the one factory', () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this repo's own wiring.ts
    const source = readFileSync(WIRING, 'utf8');
    // RunAnalysisService (api) and ModelAnalyst (worker), and no registry built any other way.
    expect(source.match(/kinds: analysisKinds\(\),/g)).toHaveLength(2);
    expect(source).not.toMatch(/defaultAnalysisKinds|new AnalysisKindRegistry/);
  });

  it('holds run_question@1', () => {
    expect(analysisKinds().has(RUN_QUESTION_KIND)).toBe(true);
  });
});
