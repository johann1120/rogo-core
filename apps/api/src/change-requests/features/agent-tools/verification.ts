// The verification tools (model-step-tools 5.7, 5.8): `spec_files` — the specs for a source path
// under the repository's spec patterns, each with its test titles — and `verification_facts` —
// what Rogo runs at the submit, in local verification and outside the developer. Presentation
// only: one call into each owner (`specsForSource`, `testTitlesOf`, `verificationFactsOf`), paged
// within the run's result ceiling.

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { testTitlesOf } from '../../../shared/core/domain/citation/index.js';
import { isSpecPath, specsForSource } from '../../../shared/core/domain/spec-patterns.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';

const PAGE = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer to the same input returned.');

// The most specs one answer lists with their titles.
const SPECS_SHOWN = 20;

function repoPathOf(raw: unknown): string {
  const path = typeof raw === 'string' ? normalizeRepoPath(raw) : null;
  if (path === null || path.split('/').includes('..'))
    throw new ToolCallRefusedError(`"${String(raw)}" is not a repository-relative path.`);
  return path;
}

export const specFilesTool = crRunTool({
  name: 'spec_files',
  description:
    "The specs for a source path under the repository's spec patterns — beside it first, then " +
    'anywhere in the tree — each with its test titles and their lines; a spec path gives its own ' +
    'titles. Also the patterns a spec path is held to (a deferred spec must match one).',
  inputShape: { path: z.string().min(1).max(300), page: PAGE },
  needs: ['specPatterns', 'listWorking', 'readWorking', 'responseLimit'],
  bind: (facts) => async (input) => {
    const path = repoPathOf(input['path']);
    const patterns = await facts.specPatterns();
    const specs = specsForSource(path, await facts.listWorking(), patterns);
    const shown = [];
    for (const spec of specs.slice(0, SPECS_SHOWN)) {
      const content = await facts.readWorking(spec);
      const titles = content === null ? null : testTitlesOf(content);
      shown.push({
        path: spec,
        tests: titles?.tests ?? [],
        suites: titles?.suites ?? [],
        ...(titles !== null && titles.generated > 0 && { generated: titles.generated }),
      });
    }
    return pagedResult(
      {
        path,
        isSpec: isSpecPath(path, patterns),
        patterns,
        specs: shown,
        ...(specs.length > shown.length && { notShown: specs.slice(shown.length) }),
      },
      facts.responseLimit,
      typeof input['page'] === 'string' ? input['page'] : null,
    );
  },
});

export const verificationFactsTool = crRunTool({
  name: 'verification_facts',
  description:
    'What Rogo runs to verify this work, and where: the commands the submit runs in your ' +
    'sandbox, the required scripts local verification runs on a managed lease after you, and ' +
    'every name that runs outside the developer — never yours to run or name as done.',
  inputShape: { page: PAGE },
  needs: ['verificationFacts', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(
      await facts.verificationFacts(),
      facts.responseLimit,
      typeof input['page'] === 'string' ? input['page'] : null,
    ),
});
