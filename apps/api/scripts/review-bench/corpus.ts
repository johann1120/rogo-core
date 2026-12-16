// The review bench's corpus (_plans/design-review-rework/verified-review-cycle.md 0.1, 0.2), read
// as `apps/api/test/fixtures/review-bench/README.md` fixes it: `corpus.json` (the designs and the
// findings raised against them), each design's delivered files, and `claims/<designId>.json` (the
// labelled claims about existing code). Read and checked here once; the runner and the score read
// only what this returns.
//
// A claim's shape is the wire shape Phase 1.1 adds (`claimsShape`), kept here until it exists:
// `claimSchema` is also what a doer-written claim on a delivered `result.json` is read with
// (`doerClaimsOf`) — none is written today, and none is then read.

/* eslint-disable security/detect-non-literal-fs-filename -- paths are the corpus's own, under its folder */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { bareSubmission } from '../../src/change-requests/core/deliverables/submission-file.js';

export const FINDING_CLASSES = ['M', 'V', 'K', 'X', 'D'] as const;
export type FindingClass = (typeof FINDING_CLASSES)[number];

export const CLAIM_KINDS = [
  'exists',
  'fields',
  'order',
  'setting',
  'command',
  'shell_flag',
  'area',
  'doc_fact',
  // The behaviour kinds (verified-review-cycle 11.3; corpus `review-bench-code/`).
  'can_throw',
  'reachable',
  'failure',
  'retention',
] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

const designSchema = z.object({
  id: z.string().min(1),
  cr: z.string(),
  repo: z.string(),
  cycle: z.number().int(),
  branch: z.string(),
  commit: z.string().min(7),
  stepPath: z.string().min(1),
  baseSha: z.string().min(7),
  files: z.object({ design: z.string().min(1), result: z.string().min(1) }),
});
export type CorpusDesign = z.infer<typeof designSchema>;

const findingSchema = z.object({
  id: z.string().min(1),
  cr: z.string(),
  gate: z.string(),
  round: z.number().int(),
  commentId: z.string(),
  // The disputed obligation, when the finding names one.
  obligation: z.string().nullable().optional(),
  designId: z.string().min(1),
  text: z.string(),
  class: z.enum(FINDING_CLASSES),
  origin: z.string(),
  mappedKind: z.string().nullable().optional(),
  claimIds: z.array(z.string()).default([]),
  evidence: z.string().optional(),
});
export type CorpusFinding = z.infer<typeof findingSchema>;

const corpusSchema = z.object({
  version: z.literal(1),
  designs: z.array(designSchema),
  findings: z.array(findingSchema),
});

// A claim as a doer states it (Phase 1.1's `claimsShape`).
export const claimSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(CLAIM_KINDS),
  statement: z.string(),
  subject: z.object({ path: z.string(), symbol: z.string().optional() }),
  locators: z.array(z.string()).default([]),
  expected: z.unknown(),
});
export type BenchClaim = z.infer<typeof claimSchema>;

// A claim of 0.2: checked at the base SHA by hand and labelled.
const labelledClaimSchema = claimSchema.extend({
  // true = holds at baseSha, false = does not.
  label: z.boolean(),
  findingIds: z.array(z.string()).default([]),
  confirmedBy: z.string().optional(),
});
export type LabelledClaim = z.infer<typeof labelledClaimSchema>;

export interface LoadedDesign extends CorpusDesign {
  // Its labelled claims; `[]` when it has no claims file (`claimsFile: false`).
  claims: LabelledClaim[];
  claimsFile: boolean;
}

export interface LoadedCorpus {
  dir: string;
  designs: LoadedDesign[];
  findings: CorpusFinding[];
  // What does not hold together — a finding on a design the index lacks, a claim id a finding
  // names that its design's claims file does not have, an unreadable claims file. Reported, never
  // thrown: a half-filled corpus is still benched on what it has.
  problems: string[];
}

/** The corpus at `dir`; throws only when `corpus.json` itself cannot be read or parsed. */
export async function loadCorpus(dir: string): Promise<LoadedCorpus> {
  const indexPath = path.join(dir, 'corpus.json');
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(indexPath, 'utf8'));
  } catch (error) {
    throw new Error(`review-bench: cannot read ${indexPath}: ${errorMessage(error)}`, {
      cause: error,
    });
  }
  const parsed = corpusSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 8)
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`review-bench: ${indexPath} is not the README's format — ${issues.join('; ')}`);
  }
  const problems: string[] = [];
  const designs: LoadedDesign[] = [];
  for (const design of parsed.data.designs) {
    designs.push(await withClaims(dir, design, problems));
  }
  problems.push(...consistencyProblems(designs, parsed.data.findings));
  return { dir, designs, findings: parsed.data.findings, problems };
}

async function withClaims(
  dir: string,
  design: CorpusDesign,
  problems: string[],
): Promise<LoadedDesign> {
  const claimsPath = path.join(dir, 'claims', `${design.id}.json`);
  let text: string;
  try {
    text = await readFile(claimsPath, 'utf8');
  } catch {
    return { ...design, claims: [], claimsFile: false };
  }
  const parsed = z.array(labelledClaimSchema).safeParse(safeJson(text));
  if (!parsed.success) {
    problems.push(
      `claims/${design.id}.json is not the README's claim format; its claims are left out`,
    );
    return { ...design, claims: [], claimsFile: false };
  }
  return { ...design, claims: parsed.data, claimsFile: true };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** What in a corpus does not hold together (see `LoadedCorpus.problems`). */
export function consistencyProblems(
  designs: readonly LoadedDesign[],
  findings: readonly CorpusFinding[],
): string[] {
  const problems: string[] = [];
  const byId = new Map(designs.map((design) => [design.id, design]));
  const seen = new Set<string>();
  for (const finding of findings) {
    if (seen.has(finding.id)) problems.push(`finding ${finding.id} is listed twice`);
    seen.add(finding.id);
    const design = byId.get(finding.designId);
    if (design === undefined) {
      problems.push(
        `finding ${finding.id} names design ${finding.designId}, which the index lacks`,
      );
      continue;
    }
    const claimIds = new Set(design.claims.map((claim) => claim.id));
    for (const claimId of finding.claimIds) {
      if (design.claimsFile && !claimIds.has(claimId)) {
        problems.push(
          `finding ${finding.id} names claim ${claimId}, not in claims/${design.id}.json`,
        );
      }
    }
  }
  return problems;
}

// ── a design's delivered files ───────────────────────────────────────────────

export interface Delivered {
  // `detailed-design.md`, as delivered.
  designMarkdown: string;
  // `result.json`: the payload the doer's submit was accepted with.
  result: Record<string, unknown>;
}

/** A design's delivered files, read off the corpus folder. Throws on a missing or bad file. */
export async function readDelivered(dir: string, design: CorpusDesign): Promise<Delivered> {
  const designMarkdown = await readFile(path.join(dir, design.files.design), 'utf8');
  // The bare submission; a delivery-shaped file reads as the payload it carries.
  const result: unknown = bareSubmission(
    JSON.parse(await readFile(path.join(dir, design.files.result), 'utf8')),
  );
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    throw new Error(`${design.files.result} is not a JSON object`);
  }
  return { designMarkdown, result: result as Record<string, unknown> };
}

/**
 * The claims a doer wrote on its delivery (`result.claims`, Phase 1.3): each that has the claim
 * shape. None today — a delivery without the field has none, and that is not an error.
 */
export function doerClaimsOf(result: Record<string, unknown>): BenchClaim[] {
  const claims = result['claims'];
  if (!Array.isArray(claims)) return [];
  return claims.flatMap((claim) => {
    const parsed = claimSchema.safeParse(claim);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The CR docs folder a design's step folder sits in (`<crDir>/steps/<step>/cycle-<n>`). */
export function crDirOf(design: Pick<CorpusDesign, 'stepPath'>): string | null {
  const at = design.stepPath.indexOf('/steps/');
  return at <= 0 ? null : design.stepPath.slice(0, at);
}
