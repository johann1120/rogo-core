// Governance's `code_map` tool (model-step-tools 5.4): the code map's own answers per repository —
// a path's areas and labels, the policy governing a folder, each area's compiled rigor, the change
// request's area list, a new id checked for collision — and a bad question refused.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import {
  compileAreaIndexFromFiles,
  FUNCTIONAL_AREA_LIST_PATH,
} from '../../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  lazyCodeMapRepository,
  type RunCodeMap,
} from '../../../../src/governance/core/code-map-driven-governance/code-map-read.js';
import { codeMapTool } from '../../../../src/governance/features/agent-tools/code-map.js';

const CTX = {} as SessionToolContext;

const LIST = `functionalAreas:
  - id: billing
    name: Billing
    purpose: Money in.
  - id: invoicing
    name: Invoicing
    purpose: Raising invoices.
    parent: billing
    formerly: [invoices]
  - id: payments
    name: Payments
    purpose: Taking payment.
    parent: billing
`;

const FILES: Record<string, string> = {
  [FUNCTIONAL_AREA_LIST_PATH]: LIST,
  'server/invoicing/_rogo/policy.yaml': 'functionalAreas: [invoicing]\nrigor: full\n',
  'server/payments/_rogo/policy.yaml': 'functionalAreas: [payments]\nrigor: minimal\n',
  'server/invoicing/raise.ts': 'x',
  'server/payments/take.ts': 'x',
};

function index(): Promise<CompiledAreaIndex> {
  const files = new Map(Object.entries(FILES));
  return compileAreaIndexFromFiles([...files.keys()], (rel) =>
    Promise.resolve(files.get(rel) ?? null),
  );
}

let compiles = 0;
const MAP: RunCodeMap = {
  repositories: [
    lazyCodeMapRepository('repository', () => {
      compiles += 1;
      return index();
    }),
  ],
  crAreas: () => Promise.resolve({ primary: 'invoicing', touched: ['payments'] }),
};

function ask(input: Record<string, unknown>, map: RunCodeMap = MAP) {
  return bindEntry(codeMapTool, { codeMap: map, responseLimit: responseLimitOf(20_000) }).handler(
    input,
    CTX,
  ) as Promise<Record<string, unknown>>;
}

describe('code_map', () => {
  it('area_of: each path with its areas and labels', async () => {
    const answer = await ask({
      question: 'area_of',
      paths: ['server/invoicing/raise.ts', 'README.md'],
    });
    expect(answer['repository']).toBe('repository');
    expect(answer['paths']).toEqual([
      expect.objectContaining({
        path: 'server/invoicing/raise.ts',
        areas: ['invoicing'],
        rigor: 'full',
        unclaimed: false,
      }),
      expect.objectContaining({ path: 'README.md', areas: [], unclaimed: true }),
    ]);
  });

  it('policy_of: the policy in the folder, or the deepest above it', async () => {
    expect(await ask({ question: 'policy_of', folder: 'server/payments' })).toMatchObject({
      folder: 'server/payments',
      policy: { dir: 'server/payments', areas: ['payments'], rigor: 'minimal' },
    });
    expect(await ask({ question: 'policy_of', folder: 'server/payments/deep' })).toMatchObject({
      policy: { dir: 'server/payments' },
    });
  });

  it('rigor: each area of the change request compiled over what it covers; a parent the strictest', async () => {
    expect(await ask({ question: 'rigor' })).toMatchObject({
      rigor: [
        { area: 'invoicing', rigor: 'full' },
        { area: 'payments', rigor: 'minimal' },
      ],
    });
    // A parent answers to the floor any child declares; a former id for what it became.
    expect(await ask({ question: 'rigor', area: 'billing' })).toMatchObject({
      rigor: [{ area: 'billing', rigor: 'full' }],
    });
    expect(await ask({ question: 'rigor', area: 'invoices' })).toMatchObject({
      rigor: [{ area: 'invoices', rigor: 'full' }],
    });
  });

  it("areas: the change request's list and every area the map defines", async () => {
    const answer = await ask({ question: 'areas' });
    expect(answer['changeRequest']).toEqual({ primary: 'invoicing', touched: ['payments'] });
    expect((answer['defined'] as { id: string }[]).map((area) => area.id)).toEqual([
      'billing',
      'invoicing',
      'payments',
    ]);
  });

  it('check_id: a declared or former id collides, a new one is free', async () => {
    expect(await ask({ question: 'check_id', id: 'invoices' })).toMatchObject({ collides: true });
    expect(await ask({ question: 'check_id', id: 'unmapped' })).toMatchObject({ collides: true });
    expect(await ask({ question: 'check_id', id: 'refunds' })).toMatchObject({ collides: false });
  });

  it('compiles each repository once, and refuses what it cannot answer', async () => {
    expect(compiles).toBe(1);
    await expect(ask({ question: 'area_of' })).rejects.toThrow(ToolCallRefusedError);
    await expect(ask({ question: 'area_of', paths: ['../x'] })).rejects.toThrow(
      /repository-relative/u,
    );
    await expect(ask({ question: 'areas', repository: 'other' })).rejects.toThrow(
      /No repository "other": one of repository/u,
    );
    const none: RunCodeMap = { ...MAP, crAreas: () => Promise.resolve(null) };
    await expect(ask({ question: 'rigor' }, none)).rejects.toThrow(/names no areas yet/u);
  });
});
