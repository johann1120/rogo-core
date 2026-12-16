// Governance's `document` tool (model-step-tools 5.2): a control document's full text from the
// change request's pinned superset — owed when it is on the run's own profile, only available when
// a cap or a filter left it off — never the catalog as it is now, and paged within the run's ceiling.

import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../../src/agent-execution/core/ports/session-tools.js';
import {
  bindEntry,
  RunToolBindError,
} from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import type { RunDocuments } from '../../../../src/governance/core/document-driven-governance/document-read.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../../src/governance/core/document-driven-governance/profile.js';
import type { GovernanceRunFacts } from '../../../../src/governance/core/run-tools/run-facts.js';
import { documentTool } from '../../../../src/governance/features/agent-tools/documents.js';

const CTX = {} as SessionToolContext;

function entry(id: string, body: string): DocumentProfileEntry {
  return {
    id,
    title: `Title of ${id}`,
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['testing'],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body,
    bodySections: [{ heading: 'Statement', content: body }],
    statement: 'The thing holds.',
    digest: 'abcd1234',
    matchedBy: ['solution_architect'],
  };
}

function profile(...entries: DocumentProfileEntry[]): DocumentProfile {
  return { schemaVersion: 1, profileDigest: 'digest', warnings: [], entries };
}

// The superset as design triage pinned it: `rule.capped` is in it, but the activity's profile
// (its cap) left it off.
const PINNED = profile(
  entry('rule.owed', 'pinned owed text'),
  entry('rule.capped', 'pinned capped'),
);
const OWED = profile({ ...entry('rule.owed', 'pinned owed text'), obligationStage: 'design' });

function call(documents: RunDocuments, input: Record<string, unknown>, chars = 4000) {
  const facts: GovernanceRunFacts = { documents, responseLimit: responseLimitOf(chars) };
  return bindEntry(documentTool, facts).handler(input, CTX) as Promise<Record<string, unknown>>;
}

const run: RunDocuments = { owed: OWED, pinned: () => Promise.resolve(PINNED) };

describe('document', () => {
  it('an owed document: its full text, said owed', async () => {
    const answer = await call(run, { id: 'rule.owed' });
    expect(answer).toMatchObject({
      id: 'rule.owed',
      owed: true,
      body: 'pinned owed text',
      sourceFile: '_rogo/rules/rule.owed.md',
      sections: ['Statement'],
      next: null,
    });
    expect(String(answer['says'])).toMatch(/^Owed by this activity/u);
  });

  it('a document the activity profile capped: returned from the pinned superset as available', async () => {
    const answer = await call(run, { id: 'rule.capped' });
    expect(answer).toMatchObject({ id: 'rule.capped', owed: false, body: 'pinned capped' });
    expect(String(answer['says'])).toMatch(/^Available only/u);
    // Reading it changed nothing owed.
    expect(OWED.entries.map((owed) => owed.id)).toEqual(['rule.owed']);
  });

  it('reads the pinned bytes alone: a catalog edit after pinning is not seen', async () => {
    // The tool has no catalog read: what it answers is the pinned profile's body, whatever
    // `_rogo/` says now.
    const edited: RunDocuments = {
      owed: null,
      pinned: () => Promise.resolve(profile(entry('rule.capped', 'pinned capped'))),
    };
    expect(await call(edited, { id: 'rule.capped' })).toMatchObject({ body: 'pinned capped' });
  });

  it('before pinning: the run reads its own documents', async () => {
    const unpinned: RunDocuments = { owed: OWED, pinned: () => Promise.resolve(null) };
    expect(await call(unpinned, {})).toEqual({
      pinned: false,
      documents: [
        {
          id: 'rule.owed',
          title: 'Title of rule.owed',
          kind: 'rule',
          severity: 'blocking',
          owed: true,
        },
      ],
    });
  });

  it('no id: every readable document, each marked owed or not', async () => {
    const answer = await call(run, {});
    expect(answer['pinned']).toBe(true);
    expect(
      (answer['documents'] as { id: string; owed: boolean }[]).map((doc) => [doc.id, doc.owed]),
    ).toEqual([
      ['rule.owed', true],
      ['rule.capped', false],
    ]);
  });

  it('an unknown id is refused, naming the ones there are', async () => {
    await expect(call(run, { id: 'rule.nope' })).rejects.toThrow(ToolCallRefusedError);
    await expect(call(run, { id: 'rule.nope' })).rejects.toThrow(/rule\.owed, rule\.capped/u);
  });

  it('a long body is paged', async () => {
    const long = Array.from({ length: 400 }, (_, n) => `line ${String(n)} ${'x'.repeat(30)}`).join(
      '\n',
    );
    const paged: RunDocuments = {
      owed: profile(entry('rule.long', long)),
      pinned: () => Promise.resolve(null),
    };
    const first = await call(paged, { id: 'rule.long' });
    expect(typeof first['next']).toBe('string');
    const second = await call(paged, { id: 'rule.long', page: first['next'] });
    expect(String(first['body']) + String(second['body'])).toContain('line 1 ');
    expect(String(second['body']).length).toBeGreaterThan(0);
  });

  it('a run without documents is refused at bind time', () => {
    expect(() => bindEntry(documentTool, { responseLimit: responseLimitOf(4000) })).toThrow(
      RunToolBindError,
    );
  });
});
