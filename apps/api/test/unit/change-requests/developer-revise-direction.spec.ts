/* eslint-disable security/detect-non-literal-fs-filename -- the repository's own prompt file */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import {
  DEVELOPER_REVISE_DIRECTION,
  DEVELOPER_REVISE_TOOL_NOTE,
} from '../../../src/change-requests/core/activities/developer/revise-direction.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { renderFailedList } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { renderReviseBrief } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import {
  REVISE_EDIT_WITHOUT_FIXES,
  REVISE_OUT_OF_BOUNDS,
  reviseScopeFindings,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { contractForRun } from '../../../src/change-requests/core/structured-contract/for-run.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  listStructuredContracts,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

import {
  DEVELOPER_ROUND_1_READY,
  DEVELOPER_ROUND_2,
  EXCHANGE_BASE_RECORD,
  EXCHANGE_FAILED_LIST,
  EXCHANGE_FILES,
} from './_multi-round-exchange.js';

const PROMPT = readFileSync(
  fileURLToPath(new URL('../../../../../_docs/prompts/developer.md', import.meta.url)),
  'utf8',
);
const SENTENCES = [
  DEVELOPER_REVISE_DIRECTION.direction,
  DEVELOPER_REVISE_DIRECTION.answers,
  DEVELOPER_REVISE_DIRECTION.citedLocations,
];

let revise: StructuredContract;

const reviseBase = {
  baseRecordId: EXCHANGE_BASE_RECORD,
  baseDigest: payloadDigest(DEVELOPER_ROUND_1_READY),
  basePayload: DEVELOPER_ROUND_1_READY,
  failedList: EXCHANGE_FAILED_LIST,
};
const ctx = {
  revise: reviseBase,
  reviewProtocol: { findingProtocol: 2 },
  pathExists: () => true,
  plannedStepIds: ['S1', 'S2'],
};

function refusalOf(envelope: unknown, code: string): string {
  const merged = mergeRevise(revise, ctx, envelope);
  if (merged.kind !== 'merged') throw new Error(JSON.stringify(merged));
  const payload = (revise.storedSchema ?? revise.schema).parse(revise.schema.parse(merged.payload));
  return (
    reviseScopeFindings(revise, payload, ctx).find((finding) => finding.code === code)?.reason ?? ''
  );
}

beforeAll(async () => {
  resetStructuredContracts();
  registerActivityContracts();
  revise = await contractForRun(developerContract.id, 'cr', () => Promise.resolve(null), {
    revise: true,
    findingProtocol: 2,
  });
});

describe("the developer's one revise direction", () => {
  it('is declared by the developer alone', () => {
    const declaring = listStructuredContracts()
      .filter(
        (contract) =>
          contract.reviewProtocol?.side === 'doer' &&
          contract.reviewProtocol.reviseDirection !== undefined,
      )
      .map((contract) => contract.id);
    expect(declaring).toEqual([developerContract.id]);
  });

  it('is in the prompt word for word', () => {
    for (const sentence of SENTENCES) {
      for (const part of sentence.split('. ')) expect(PROMPT).toContain(part.replace(/\.$/, ''));
    }
    expect(PROMPT).not.toContain('Do not rewrite');
    expect(PROMPT).not.toContain('Stay in bounds');
  });

  it('is in what the revise tool says', () => {
    const tool = revise
      .buildTools({
        activityRecordId: 'r',
        changeRequestId: 'cr',
        phaseId: 'p',
        planPhaseId: 'P1',
        worktreePath: '/nonexistent',
        crDocsDir: '/nonexistent/_rogo',
        persister: { mergeOutputData: () => Promise.resolve() },
      } as never)
      .sessionTools.tools.find((candidate) => candidate.name === revise.submitTool);
    expect(tool?.description).toContain(DEVELOPER_REVISE_TOOL_NOTE);
    for (const sentence of SENTENCES) expect(DEVELOPER_REVISE_TOOL_NOTE).toContain(sentence);
  });

  it('heads the failed list and the brief', () => {
    const adapter = developerContract.reviewProtocol;
    if (adapter?.side !== 'doer') throw new Error('The developer is a doer.');
    const list = renderFailedList(EXCHANGE_FAILED_LIST, adapter.reviseDirection);
    const brief = renderReviseBrief({
      revise: reviseBase,
      adapter,
      submitTool: 'submit_file_changes',
      documents: [],
    });
    for (const sentence of SENTENCES) expect(list).toContain(sentence);
    expect(brief).toContain(DEVELOPER_REVISE_DIRECTION.direction);
    expect(brief).toContain(DEVELOPER_REVISE_DIRECTION.answers);
    expect(brief).toContain(DEVELOPER_REVISE_DIRECTION.citedLocations);
    expect(`${list}\n${brief}`).not.toMatch(/do not redesign|Preserve what is not in scope/i);
  });

  it('leaves a list rendered without a direction as it was', () => {
    const list = renderFailedList(EXCHANGE_FAILED_LIST);
    expect(list).toContain('Complete other failed entries within their declared scope.');
    expect(list).not.toContain(DEVELOPER_REVISE_DIRECTION.direction);
  });

  it('never tells a refused developer to take a fix back', () => {
    const withoutRow = DEVELOPER_ROUND_2.fixes.filter((row) => row.part !== EXCHANGE_FILES.scroll);
    const responses = [
      { ...DEVELOPER_ROUND_2.responses[0], parts: withoutRow.map((row) => row.part) },
    ];
    const outside = refusalOf(
      { ...DEVELOPER_ROUND_2, fixes: withoutRow, responses },
      REVISE_OUT_OF_BOUNDS,
    );
    expect(outside).toContain(DEVELOPER_REVISE_DIRECTION.citedLocations);
    expect(outside).toContain('Take back only a change that is not part of any fix.');
    expect(outside).not.toContain('do not redesign');

    const inside = DEVELOPER_ROUND_2.fixes.filter((row) => row.part !== EXCHANGE_FILES.clear);
    const unnamed = refusalOf(
      {
        ...DEVELOPER_ROUND_2,
        fixes: inside,
        responses: [{ ...DEVELOPER_ROUND_2.responses[0], parts: inside.map((row) => row.part) }],
      },
      REVISE_EDIT_WITHOUT_FIXES,
    );
    expect(unnamed).toContain('Take back only a change that is not part of any fix.');
  });
});
