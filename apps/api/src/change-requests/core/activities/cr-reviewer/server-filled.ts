// What Rogo fills in a submitted final review, and the shape the reviewer is
// asked for without it (_plans/review-panels.md 1.3): the contract's
// `normalise` and `advertisedSchema`, a pair — whatever the first fills, the
// second leaves out.
//
//   - `issues[].id` — the issue's handle within this review, which a panel's
//     consolidator names when it disposes of it. Positional (`i1`, `i2`, …),
//     so asking the model for it would buy nothing and cost refusals; a model
//     that sends one anyway keeps it while it is unique.
//
// It also normalises what the reviewer sent: each issue's `files` entry as the repo path the
// citation reader reads in it (`parseLocator`), with its line — `./src/a.ts:12` is
// `src/a.ts:12`. An entry that names no repo path is kept as sent, for the gate to refuse.
//
// The STORED schema reads the same ids: `storedReviewSchema` runs the same
// filler (`fillCrReviewIssueIds`) on every stored read, so a review recorded
// before issues had ids, or a hand-written `result.json`, reads with them too.

import {
  crReviewIssueSchema,
  type crReviewSchemas,
  fillCrReviewIssueIds,
  submitReviewGateSchema,
  submitReviewSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import { parseLocator } from '../../../../shared/core/domain/citation/index.js';

// Numbers the issues that came without a usable id. Pure: the input is never
// mutated.
export function normaliseCrReview(raw: Record<string, unknown>): Record<string, unknown> {
  const filled = fillCrReviewIssueIds(raw);
  const issues = filled['issues'];
  if (!Array.isArray(issues)) return filled;
  return {
    ...filled,
    issues: issues.map((issue: unknown) => {
      if (issue === null || typeof issue !== 'object' || Array.isArray(issue)) return issue;
      const files: unknown = (issue as Record<string, unknown>)['files'];
      return Array.isArray(files)
        ? { ...issue, files: files.map((file: unknown) => normaliseIssueFile(file)) }
        : issue;
    }),
  };
}

// One `files` entry as `path` or `path:line[-end]`; anything that is not a string, or names no
// repo path, as sent.
export function normaliseIssueFile(file: unknown): unknown {
  if (typeof file !== 'string') return file;
  const locator = parseLocator(file);
  if (locator.path === null || locator.path === '') return file;
  if (locator.line === undefined) return locator.path;
  const end = locator.lineEnd === undefined ? '' : `-${String(locator.lineEnd)}`;
  return `${locator.path}:${String(locator.line)}${end}`;
}

// ── the advertised shape ────────────────────────────────────────────────────

// The submit schema minus the issue id — what the prompt's output schema
// shows and what the submit tool advertises — built from one set of the final
// review's schemas (`crReviewSchemas(caps)`): a run whose change request froze
// other caps advertises them (settings-registry 5.2a). The issue keeps its
// place in the key order and its `default([])`, so the published document is
// the one the tool published before issues had ids. Rebuilt from the shape
// rather than from the gate schema: the gate's total caps are a `superRefine`,
// which a JSON schema cannot express, and the advertised shape enforces
// nothing anyway — the gate schema judges.
export function advertisedCrReviewSchemaFor(s: ReturnType<typeof crReviewSchemas>) {
  return s.submit.extend({
    issues: z.array(s.issue.omit({ id: true })).default([]),
  });
}

// At the default caps, from the default instances — what the registered contract advertises.
export const advertisedCrReviewSchema = advertisedCrReviewSchemaFor({
  issue: crReviewIssueSchema,
  submit: submitReviewSchema,
  gate: submitReviewGateSchema,
});
