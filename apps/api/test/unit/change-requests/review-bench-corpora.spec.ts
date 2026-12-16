// The review bench's other corpora (_plans/design-review-rework/verified-review-cycle.md 11.1,
// 11.2): the high-level designs (`test/fixtures/review-bench-hld/`) and the release plans
// (`test/fixtures/review-bench-release-plan/`), each benched with `pnpm review:bench -- --corpus`.
// Their layout and JSON shapes are `test/fixtures/review-bench/README.md`'s, with the step's own
// delivered file in place of `detailed-design.md`; this spec holds each to them, so a bench run
// never scores against a broken index. The detailed-design corpus has its own spec
// (`review-bench-corpus.spec.ts`), which also pins its findings to research-ideas.md §2.2.
//
// What differs from that corpus: a design with no claims file (a revise that restates its first
// delivery's claims, a delivery stating none) — the bench reports it as "no claims in this mode".

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folders */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLAIM_KINDS, claimsShape } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures');

interface CorpusUnderTest {
  folder: string;
  // `<cr>-<step><n>`, and the file a design delivered that its claims' locators point into.
  designId: RegExp;
  designFile: string;
  findingId: RegExp;
  // The findings by class, and how many labelled claims the corpus holds.
  classes: Partial<Record<'M' | 'V' | 'K' | 'X' | 'D', number>>;
  claims: number;
}

const CORPORA: CorpusUnderTest[] = [
  {
    folder: 'review-bench-hld',
    designId: /^cr\d+-hld\d+$/,
    designFile: 'design.md',
    findingId: /^cr\d+-hld-r\d+-c\d+$/,
    classes: { M: 1 },
    claims: 25,
  },
  {
    // The release plans of CR-14 and CR-15. CR-15's planner delivered twice in its cycle-1 step
    // (`cr15-rp1`, then the revise `cr15-rp1b` that answered the plan review's round 1); the
    // claims are labelled once, on the delivery the findings were raised against.
    folder: 'review-bench-release-plan',
    designId: /^cr\d+-rp\d+b?$/,
    designFile: 'plan.yaml',
    findingId: /^cr\d+-rp-r\d+-c\d+$/,
    classes: { D: 4 },
    claims: 22,
  },
];

const sha = z.string().regex(/^[0-9a-f]{40}$/);

const designSchema = z.strictObject({
  id: z.string(),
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
  id: z.string(),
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

const labelledClaimSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(CLAIM_KINDS),
  statement: z.string().min(1),
  subject: z.strictObject({ path: z.string().min(1), symbol: z.string().min(1).optional() }),
  locators: z.array(z.string()).min(1),
  expected: z.unknown(),
  label: z.boolean(),
  findingIds: z.array(z.string()).optional(),
  confirmedBy: z.string().min(1),
});
type LabelledClaim = z.infer<typeof labelledClaimSchema>;

function byName(a: string, b: string): number {
  return a.localeCompare(b);
}

// A labelled claim's number: `<designId>-k<n>` → n; null for an id of any other form.
function claimNumberOf(designId: string, id: string): number | null {
  const prefix = `${designId}-k`;
  const rest = id.startsWith(prefix) ? id.slice(prefix.length) : '';
  return /^\d+$/.test(rest) ? Number(rest) : null;
}

function load(spec: CorpusUnderTest) {
  const dir = path.join(FIXTURES, spec.folder);
  const readJson = (file: string): unknown =>
    JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
  const corpus = corpusSchema.parse(readJson('corpus.json'));
  const claimsByDesign = new Map<string, LabelledClaim[]>(
    readdirSync(path.join(dir, 'claims'))
      .filter((file) => file.endsWith('.json'))
      .map((file) => [
        path.basename(file, '.json'),
        z.array(labelledClaimSchema).parse(readJson(path.join('claims', file))),
      ]),
  );
  return { dir, readJson, corpus, claimsByDesign };
}

describe.each(CORPORA)('review bench corpus $folder', (spec) => {
  const { dir, readJson, corpus, claimsByDesign } = load(spec);
  const allClaims = [...claimsByDesign.values()].flat();
  const claimById = new Map(allClaims.map((claim) => [claim.id, claim]));
  const findingById = new Map(corpus.findings.map((finding) => [finding.id, finding]));
  const designIds = new Set(corpus.designs.map((design) => design.id));

  it('holds its findings, classed, with unique ids; a mapped kind on every M and on no other', () => {
    const counts: Record<string, number> = {};
    for (const finding of corpus.findings) {
      expect(finding.id, finding.id).toMatch(spec.findingId);
      counts[finding.class] = (counts[finding.class] ?? 0) + 1;
      if (finding.class === 'M') expect(finding.mappedKind, finding.id).not.toBeUndefined();
      else expect(finding.mappedKind, finding.id).toBeUndefined();
    }
    expect(counts).toEqual(spec.classes);
    expect(findingById.size).toBe(corpus.findings.length);
  });

  it('pins every design to its delivered files, a full commit and a full base SHA', () => {
    expect(designIds.size).toBe(corpus.designs.length);
    for (const design of corpus.designs) {
      expect(design.id).toMatch(spec.designId);
      expect(design.files.design).toBe(`designs/${design.id}/${spec.designFile}`);
      expect(design.files.result).toBe(`designs/${design.id}/result.json`);
      expect(existsSync(path.join(dir, design.files.design)), design.id).toBe(true);
      expect(readJson(design.files.result), design.id).toEqual(expect.any(Object));
    }
  });

  it("raises every finding against a corpus design on that design's CR", () => {
    for (const finding of corpus.findings) {
      const design = corpus.designs.find((d) => d.id === finding.designId);
      expect(design, finding.id).toBeDefined();
      expect(design?.cr, finding.id).toBe(finding.cr);
    }
  });

  it('names each claims file after a corpus design, its ids prefixed by that design', () => {
    expect(allClaims).toHaveLength(spec.claims);
    for (const designId of [...claimsByDesign.keys()].toSorted(byName)) {
      expect(designIds.has(designId), designId).toBe(true);
    }
    for (const [designId, claims] of claimsByDesign) {
      for (const claim of claims)
        expect(claimNumberOf(designId, claim.id), claim.id).not.toBeNull();
    }
    expect(claimById.size).toBe(allClaims.length);
  });

  it("is the wire claim shape plus its label: each file parses as one delivery's `claims`", () => {
    for (const [designId, claims] of claimsByDesign) {
      const wire = claims.map(
        ({ id, label: _label, findingIds: _findingIds, confirmedBy: _confirmedBy, ...claim }) => ({
          ...claim,
          id: `k${String(claimNumberOf(designId, id))}`,
        }),
      );
      const parsed = claimsShape.claims.safeParse(wire);
      expect(parsed.success, `${designId}: ${parsed.error?.message ?? ''}`).toBe(true);
    }
  });

  it('ties every false claim to a finding that lists it back, and no true claim to any', () => {
    for (const finding of corpus.findings) {
      for (const claimId of finding.claimIds) {
        const claim = claimById.get(claimId);
        expect(claim?.label, `${finding.id} → ${claimId}`).toBe(false);
        expect(
          claimsByDesign.get(finding.designId)?.some((c) => c.id === claimId),
          claimId,
        ).toBe(true);
        expect(claim?.findingIds ?? [], claimId).toContain(finding.id);
      }
    }
    for (const claim of allClaims) {
      if (claim.label) {
        expect(claim.findingIds ?? [], claim.id).toEqual([]);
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

  it("points every locator at a line of its design's delivered file", () => {
    for (const [designId, claims] of claimsByDesign) {
      const lines = readFileSync(
        path.join(dir, 'designs', designId, spec.designFile),
        'utf8',
      ).split('\n').length;
      for (const claim of claims) {
        for (const locator of claim.locators) {
          const [file, line] = locator.split(':');
          expect(file, `${claim.id} ${locator}`).toBe(spec.designFile);
          expect(Number(line), `${claim.id} ${locator}`).toBeGreaterThan(0);
          expect(Number(line), `${claim.id} ${locator}`).toBeLessThanOrEqual(lines);
        }
      }
    }
  });
});
