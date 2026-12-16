// The editor answers' typed fixtures (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.1): each
// one is what its tool's result schema returns, unchanged, and a fixture that drifts from its
// schema fails at load. The duration causes read at two times differ in `says` alone — the trap a
// renderer must not copy into its block.

import { CR_READ_TOOL_RESULTS, deployedResultSchema, OPS_TOOL_RESULTS } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  AGED_CAUSES,
  crChanges,
  crDocuments,
  crLogs,
  crTiming,
  crTranscriptAgent,
  crTranscriptAgentEnded,
  crTranscriptSystemStep,
  deployed,
  deployment,
  EXPLAINED_CAUSES,
  explainCrAt,
  explainCrVerifying,
  listCrs,
  READ_AT,
  READ_AT_LATER,
  subscriptionsList,
  systemStatus,
  typed,
  whatsWaiting,
} from '../../_helpers/editor-answer-fixtures.js';

const FIXTURES: [string, z.ZodType, unknown][] = [
  ...EXPLAINED_CAUSES.map((kind): [string, z.ZodType, unknown] => [
    `explain_cr (${kind})`,
    CR_READ_TOOL_RESULTS.explain_cr,
    explainCrAt(kind),
  ]),
  ['explain_cr (verifying)', CR_READ_TOOL_RESULTS.explain_cr, explainCrVerifying()],
  ['cr_logs', CR_READ_TOOL_RESULTS.cr_logs, crLogs],
  ['cr_timing', CR_READ_TOOL_RESULTS.cr_timing, crTiming],
  ['cr_changes', CR_READ_TOOL_RESULTS.cr_changes, crChanges],
  ['cr_documents', CR_READ_TOOL_RESULTS.cr_documents, crDocuments],
  ['cr_transcript (agent, running)', CR_READ_TOOL_RESULTS.cr_transcript, crTranscriptAgent],
  ['cr_transcript (agent, ended)', CR_READ_TOOL_RESULTS.cr_transcript, crTranscriptAgentEnded],
  ['cr_transcript (system step)', CR_READ_TOOL_RESULTS.cr_transcript, crTranscriptSystemStep],
  ['whats_waiting', CR_READ_TOOL_RESULTS.whats_waiting, whatsWaiting],
  ['list_crs', CR_READ_TOOL_RESULTS.list_crs, listCrs],
  ['deployed', OPS_TOOL_RESULTS.deployed, deployed],
  ['deployment', OPS_TOOL_RESULTS.deployment, deployment],
  ['system_status', OPS_TOOL_RESULTS.system_status, systemStatus],
  ['subscriptions_list', OPS_TOOL_RESULTS.subscriptions_list, subscriptionsList],
];

// Every string in `value` not under a `says` or `text` key, with its path.
function stringsOutsideProse(value: unknown, at = '$'): [string, string][] {
  if (typeof value === 'string') return [[at, value]];
  if (Array.isArray(value))
    return value.flatMap((item, i) => stringsOutsideProse(item, `${at}[${String(i)}]`));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === 'says' || key === 'text' ? [] : stringsOutsideProse(item, `${at}.${key}`),
  );
}

const withoutSays = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (key, item: unknown) => (key === 'says' ? undefined : item));

describe('the editor answer fixtures', () => {
  it.each(FIXTURES)('%s is its result schema’s output, unchanged', (_name, schema, fixture) => {
    expect(schema.parse(fixture)).toEqual(fixture);
  });

  it('refuses a fixture with a field its schema does not hold, or missing one it needs', () => {
    expect(() =>
      typed(deployedResultSchema, { ...deployed, region: 'eu' } as z.input<
        typeof deployedResultSchema
      >),
    ).toThrow(/fixture drifted from its schema/);
    const missing = { deploySha: deployed.deploySha, apiVersion: deployed.apiVersion };
    expect(() =>
      typed(deployedResultSchema, missing as z.input<typeof deployedResultSchema>),
    ).toThrow();
  });

  it.each(
    AGED_CAUSES,
  )('%s read at two times differs in `says` only — its age — never in cause, step or start', (kind) => {
    const early = explainCrAt(kind, READ_AT);
    const late = explainCrAt(kind, READ_AT_LATER);
    expect(early.facts?.says).not.toBe(late.facts?.says);
    expect(early.facts?.says).toMatch(/ for \d+ minutes\.$/);
    expect(early.says).not.toBe(late.says);
    expect(withoutSays(early)).toEqual(withoutSays(late));
    expect(early.facts?.cause).toEqual(late.facts?.cause);
    expect(early.facts?.since).toBe(late.facts?.since);
  });

  it('carries no age outside its prose: every time is absolute', () => {
    const relative = /\b(ago|minutes?|hours?|seconds?)\b/;
    for (const [name, , fixture] of FIXTURES) {
      const aged = stringsOutsideProse(fixture).filter(([, text]) => relative.test(text));
      expect(aged, name).toEqual([]);
    }
  });
});
