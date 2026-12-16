// The review bench corpus (_plans/design-review-rework/verified-review-cycle.md, steps 0.1 and 0.2):
// the 23 detailed-design findings of research-ideas.md §2.2, the delivered designs they were raised
// against, and the labelled claims each design makes about existing code. The layout and the JSON
// shapes are `test/fixtures/review-bench/README.md`'s; this spec holds the corpus to them, so a bench
// run (`pnpm review:bench`) never scores against a broken index.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const BENCH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/review-bench',
);

const CLAIM_KINDS = [
  'exists',
  'fields',
  'order',
  'setting',
  'command',
  'shell_flag',
  'area',
  'doc_fact',
] as const;

const sha = z.string().regex(/^[0-9a-f]{40}$/);

const designSchema = z.strictObject({
  id: z.string().regex(/^cr\d+-dd\d+$/),
  cr: z.string().regex(/^CR-\d+$/),
  repo: z.string().min(1),
  cycle: z.number().int().positive(),
  branch: z.string().startsWith('origin/'),
  commit: sha,
  stepPath: z.string().startsWith('_rogo/change-requests/'),
  baseSha: sha,
  files: z.strictObject({ design: z.string(), result: z.string() }),
});

const findingSchema = z.strictObject({
  id: z.string().regex(/^cr\d+-r\d+-c\d+$/),
  cr: z.string().regex(/^CR-\d+$/),
  gate: z.string().min(1),
  round: z.number().int().positive(),
  commentId: z.string().min(1),
  obligation: z.string().min(1).optional(),
  designId: z.string(),
  text: z.string().min(1),
  class: z.enum(['M', 'V', 'K', 'X', 'D']),
  origin: z.enum(['round1', 'new_from_fix', 'present_earlier', 'repeat']),
  mappedKind: z.enum(CLAIM_KINDS).nullable().optional(),
  claimIds: z.array(z.string()),
  evidence: z.string().min(1),
});

const corpusSchema = z.strictObject({
  version: z.literal(1),
  designs: z.array(designSchema),
  findings: z.array(findingSchema),
});

const claimSchema = z.strictObject({
  id: z.string().regex(/^cr\d+-dd\d+-k\d+$/),
  kind: z.enum(CLAIM_KINDS),
  statement: z.string().min(1),
  subject: z.strictObject({ path: z.string().min(1), symbol: z.string().min(1).optional() }),
  locators: z.array(z.string().regex(/^detailed-design\.md:\d+$/)).min(1),
  expected: z.unknown(),
  label: z.boolean(),
  findingIds: z.array(z.string()).optional(),
  confirmedBy: z.string().min(1),
});

type Claim = z.infer<typeof claimSchema>;

function byName(a: string, b: string): number {
  return a.localeCompare(b);
}

// README: `exists` → true; `fields` → the field list; `order` → [first, second]; `setting` → the
// default value; `command` → { script, flag? }; `shell_flag` → { flag, value }; `area` → the
// functional-area id; `doc_fact` → the quoted text.
const EXPECTED_BY_KIND: Record<(typeof CLAIM_KINDS)[number], z.ZodType> = {
  exists: z.literal(true),
  fields: z.array(z.string().min(1)).min(1),
  order: z.tuple([z.string().min(1), z.string().min(1)]),
  setting: z.union([z.string().min(1), z.number(), z.boolean()]),
  command: z.strictObject({ script: z.string().min(1), flag: z.string().min(1).optional() }),
  shell_flag: z.strictObject({ flag: z.string().min(1), value: z.string().min(1) }),
  area: z.string().min(1),
  doc_fact: z.string().min(1),
};

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(path.join(BENCH, file), 'utf8'));
}

const corpus = corpusSchema.parse(readJson('corpus.json'));
const claimFiles = readdirSync(path.join(BENCH, 'claims')).filter((f) => f.endsWith('.json'));
const claimsByDesign = new Map<string, Claim[]>(
  claimFiles.map((file) => [
    path.basename(file, '.json'),
    z.array(claimSchema).parse(readJson(path.join('claims', file))),
  ]),
);
const allClaims = [...claimsByDesign.values()].flat();
const claimById = new Map(allClaims.map((claim) => [claim.id, claim]));
const findingById = new Map(corpus.findings.map((finding) => [finding.id, finding]));
const designIds = new Set(corpus.designs.map((design) => design.id));

describe('review bench corpus', () => {
  it('holds the 23 findings of research-ideas.md §2.2, classed M 9, V 8, X 1, K 3, D 2', () => {
    expect(corpus.findings).toHaveLength(23);
    const counts: Record<string, number> = {};
    for (const finding of corpus.findings) counts[finding.class] = (counts[finding.class] ?? 0) + 1;
    expect(counts).toEqual({ M: 9, V: 8, X: 1, K: 3, D: 2 });
    expect(new Set(corpus.findings.map((f) => f.id)).size).toBe(23);
  });

  it('names a mapped claim kind (or null) on every M finding and on no other', () => {
    for (const finding of corpus.findings) {
      if (finding.class === 'M') expect(finding.mappedKind, finding.id).not.toBeUndefined();
      else expect(finding.mappedKind, finding.id).toBeUndefined();
    }
  });

  it('pins every design to its files, a full commit and a full base SHA', () => {
    expect(designIds.size).toBe(corpus.designs.length);
    for (const design of corpus.designs) {
      expect(design.files.design).toBe(`designs/${design.id}/detailed-design.md`);
      expect(design.files.result).toBe(`designs/${design.id}/result.json`);
      expect(existsSync(path.join(BENCH, design.files.design)), design.id).toBe(true);
      expect(existsSync(path.join(BENCH, design.files.result)), design.id).toBe(true);
      expect(() => readJson(design.files.result), design.id).not.toThrow();
    }
  });

  it("raises every finding against a corpus design whose files exist, on that design's CR", () => {
    for (const finding of corpus.findings) {
      const design = corpus.designs.find((d) => d.id === finding.designId);
      expect(design, finding.id).toBeDefined();
      expect(design?.cr, finding.id).toBe(finding.cr);
      expect(existsSync(path.join(BENCH, design?.files.design ?? '')), finding.id).toBe(true);
      expect(existsSync(path.join(BENCH, design?.files.result ?? '')), finding.id).toBe(true);
    }
  });

  it('has one claims file per design, its ids prefixed by the design', () => {
    expect([...claimsByDesign.keys()].toSorted(byName)).toEqual([...designIds].toSorted(byName));
    for (const [designId, claims] of claimsByDesign) {
      for (const claim of claims) expect(claim.id.startsWith(`${designId}-k`), claim.id).toBe(true);
    }
    expect(claimById.size).toBe(allClaims.length);
  });

  it("resolves every finding's claim ids to false claims of its own design that name it back", () => {
    for (const finding of corpus.findings) {
      for (const claimId of finding.claimIds) {
        const claim = claimById.get(claimId);
        expect(claim, `${finding.id} → ${claimId}`).toBeDefined();
        expect(
          claimsByDesign.get(finding.designId)?.some((c) => c.id === claimId),
          claimId,
        ).toBe(true);
        expect(claim?.label, claimId).toBe(false);
        expect(claim?.findingIds ?? [], claimId).toContain(finding.id);
      }
    }
  });

  it('ties every false claim to a finding that lists it, and no true claim to any', () => {
    for (const claim of allClaims) {
      if (claim.label) {
        expect(claim.findingIds, claim.id).toBeUndefined();
        continue;
      }
      expect(claim.findingIds?.length ?? 0, claim.id).toBeGreaterThan(0);
      for (const findingId of claim.findingIds ?? []) {
        expect(findingById.get(findingId)?.claimIds ?? [], `${claim.id} → ${findingId}`).toContain(
          claim.id,
        );
      }
    }
  });

  it("points every locator at a line of the design's delivered file", () => {
    for (const [designId, claims] of claimsByDesign) {
      const lines = readFileSync(
        path.join(BENCH, 'designs', designId, 'detailed-design.md'),
        'utf8',
      ).split('\n').length;
      for (const claim of claims) {
        for (const locator of claim.locators) {
          const line = Number(locator.split(':')[1]);
          expect(line, `${claim.id} ${locator}`).toBeGreaterThan(0);
          expect(line, `${claim.id} ${locator}`).toBeLessThanOrEqual(lines);
        }
      }
    }
  });

  it('gives every claim the expected value its kind takes', () => {
    for (const claim of allClaims) {
      const shape = EXPECTED_BY_KIND[claim.kind];
      expect(shape.safeParse(claim.expected).success, `${claim.id} (${claim.kind})`).toBe(true);
    }
  });
});
