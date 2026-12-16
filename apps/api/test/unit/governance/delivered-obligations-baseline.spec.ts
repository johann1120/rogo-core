// What each live activity is delivered from Rogo's own `_rogo/` catalog, and the obligations it
// owes (_plans/architecture-base-documents.md, Phase 0). The documents and their obligations are
// executable contracts: deprecating a document drops it from delivery, and an item's level, text or
// stage moves its digest. This pins them, so every change to the catalog shows as a named diff.
//
// Three fixtures in `test/fixtures/governance/delivered-obligations/`:
//   - `baseline.json` — the capture taken before the plan changed anything (0.1). Frozen: it is
//     what the mapping is checked against. Re-taken only on purpose, with
//     `ROGO_WRITE_DELIVERY_BASELINE=1`.
//   - `mapping.json` — every baseline obligation's fate (0.2): `retained`, `replaced` by another
//     obligation, `enforced` by a gate, or `retired` with a reason. A fate keeps the obligation's
//     strength (its level) and reach (the activities it reaches under each probe) unless it names
//     why not (`weakened`, `narrowed`).
//   - `current.txt` — the live capture, as text. A step that changes the catalog updates it
//     (`vitest run -u <this file>`) and the mapping, and names the diff in the plan.
//
// The probe is `scripts/obligations-probe.ts`, the one `pnpm obligations:list` prints.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { OBLIGATION_LEVELS, type ObligationLevel, type Rigor } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  openProbeRepo,
  type ProbeChange,
  probeActivity,
  probeCrFacts,
} from '../../../scripts/obligations-probe.js';
import { liveActivityTypes } from '../../../src/change-requests/core/activities/activity-types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const FIXTURES = path.join(HERE, '../../fixtures/governance/delivered-obligations');
const BASELINE_FILE = path.join(FIXTURES, 'baseline.json');
const MAPPING_FILE = path.join(FIXTURES, 'mapping.json');
const CURRENT_FILE = path.join(FIXTURES, 'current.txt');

// The agreed probes: the superset, the superset at full rigor, and three area sets — the harness
// and contract machinery, product, and the web (the code map has no `web` area: `cr-page` and
// `web-ui-kit` stand for it).
const PROBES: Record<string, ProbeChange> = {
  superset: { areas: null, requestKind: null, rigor: null },
  'superset rigor=full': { areas: null, requestKind: null, rigor: 'full' satisfies Rigor },
  'areas=structured-contract,temporal,harnesses': {
    areas: ['structured-contract', 'temporal', 'harnesses'],
    requestKind: null,
    rigor: null,
  },
  'areas=product': { areas: ['product'], requestKind: null, rigor: null },
  'areas=cr-page,web-ui-kit': { areas: ['cr-page', 'web-ui-kit'], requestKind: null, rigor: null },
};

interface ActivityDelivery {
  documents: string[];
  obligations: string[];
  ledger: string;
  // What the delivery cap dropped — in the baseline only: no cap exists since 1.5.
  truncated?: string[];
}

// probe → activity → what it was delivered; obligation id → its level and digests.
const captureSchema = z.object({
  probes: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({
        documents: z.array(z.string()),
        obligations: z.array(z.string()),
        ledger: z.string(),
        truncated: z.array(z.string()).optional(),
      }),
    ),
  ),
  obligations: z.record(
    z.string(),
    z.object({ level: z.enum(OBLIGATION_LEVELS), digests: z.array(z.string()) }),
  ),
});
type Capture = z.infer<typeof captureSchema>;

const fateSchema = z.discriminatedUnion('fate', [
  z.object({
    fate: z.literal('retained'),
    weakened: z.string().min(1).optional(),
    narrowed: z.string().min(1).optional(),
  }),
  z.object({
    fate: z.literal('replaced'),
    by: z.string().regex(/^[a-z0-9.-]+#\d+$/),
    weakened: z.string().min(1).optional(),
    narrowed: z.string().min(1).optional(),
  }),
  z.object({ fate: z.literal('enforced'), by: z.string().min(1) }),
  z.object({ fate: z.literal('retired'), reason: z.string().min(1) }),
]);
const mappingSchema = z.record(z.string(), fateSchema);

async function capture(): Promise<Capture> {
  const repo = await openProbeRepo(REPO_ROOT);
  const probes = new Map<string, Record<string, ActivityDelivery>>();
  const obligations = new Map<string, { level: ObligationLevel; digests: string[] }>();
  for (const [name, change] of Object.entries(PROBES)) {
    const facts = await probeCrFacts(repo.source, change);
    const byActivity = new Map<string, ActivityDelivery>();
    for (const definition of liveActivityTypes()) {
      const { profile, ledger } = probeActivity(repo.index, definition, facts);
      byActivity.set(definition.type, {
        documents: profile.entries.map((entry) => entry.id),
        obligations: ledger.obligations.map((item) => item.id),
        ledger: ledger.digest,
      });
      for (const item of ledger.obligations) {
        const seen = obligations.get(item.id) ?? { level: item.level, digests: [] };
        if (seen.level !== item.level) {
          throw new Error(`${item.id}: level ${seen.level} and ${item.level} in one catalog`);
        }
        if (!seen.digests.includes(item.digest)) seen.digests.push(item.digest);
        seen.digests.sort((a, b) => a.localeCompare(b));
        obligations.set(item.id, seen);
      }
    }
    probes.set(name, Object.fromEntries(byActivity));
  }
  return { probes: Object.fromEntries(probes), obligations: Object.fromEntries(obligations) };
}

// The live capture as reviewable text: per probe and activity one summary line, then per
// obligation its level, digests and reach.
function render(live: Capture): string {
  const lines: string[] = [];
  for (const [probe, byActivity] of Object.entries(live.probes)) {
    lines.push(`## ${probe}`);
    for (const [activity, delivery] of Object.entries(byActivity)) {
      lines.push(
        `${activity}: ${String(delivery.documents.length)} documents, ${String(delivery.obligations.length)} obligations, ledger ${delivery.ledger}`,
      );
    }
    lines.push('');
  }
  lines.push('## obligations');
  const sorted = Object.entries(live.obligations).toSorted(([a], [b]) => a.localeCompare(b));
  for (const [id, item] of sorted) {
    lines.push(`${id} ${item.level} ${item.digests.join(' ')}`);
    // Probes with the same reach share a line.
    const byReach = new Map<string, string[]>();
    for (const [probe, activities] of reachOf(live, id)) {
      const key = activities.join(' ');
      byReach.set(key, [...(byReach.get(key) ?? []), probe]);
    }
    for (const [activities, probes] of byReach)
      lines.push(`  ${probes.join(' | ')}: ${activities}`);
  }
  return `${lines.join('\n')}\n`;
}

// Probe → the activities an obligation reaches there (sorted; probes it reaches nowhere left out).
function reachOf(snapshot: Capture, id: string): Map<string, string[]> {
  const reach = new Map<string, string[]>();
  for (const [probe, byActivity] of Object.entries(snapshot.probes)) {
    const activities = Object.entries(byActivity)
      .filter(([, delivery]) => delivery.obligations.includes(id))
      .map(([activity]) => activity)
      .toSorted((a, b) => a.localeCompare(b));
    if (activities.length > 0) reach.set(probe, activities);
  }
  return reach;
}

// One line per probe's activity, so the frozen file stays small and greppable.
function compactJson(snapshot: Capture): string {
  const probes = Object.entries(snapshot.probes).map(([probe, byActivity]) => {
    const rows = Object.entries(byActivity).map(
      ([activity, delivery]) => `      ${JSON.stringify(activity)}: ${JSON.stringify(delivery)}`,
    );
    return `    ${JSON.stringify(probe)}: {\n${rows.join(',\n')}\n    }`;
  });
  const obligations = Object.entries(snapshot.obligations).map(
    ([id, item]) => `    ${JSON.stringify(id)}: ${JSON.stringify(item)}`,
  );
  return `{\n  "probes": {\n${probes.join(',\n')}\n  },\n  "obligations": {\n${obligations.join(',\n')}\n  }\n}\n`;
}

const strength = (level: ObligationLevel): number => OBLIGATION_LEVELS.indexOf(level);

// What an obligation's fate breaks: the obligation that carries it now is weaker, or reaches less,
// without the mapping saying why.
function fateProblems(
  id: string,
  fate: z.infer<typeof fateSchema>,
  baseline: Capture,
  live: Capture,
): string[] {
  if (fate.fate === 'enforced' || fate.fate === 'retired') return [];
  const carrier = fate.fate === 'replaced' ? fate.by : id;
  const was = new Map(Object.entries(baseline.obligations)).get(id);
  const now = new Map(Object.entries(live.obligations)).get(carrier);
  if (was === undefined) return [`${id}: not in the baseline`];
  if (now === undefined) return [`${id}: ${carrier} is not delivered anywhere`];
  const problems: string[] = [];
  if (strength(now.level) > strength(was.level) && fate.weakened === undefined) {
    problems.push(`${id}: ${carrier} is ${now.level}, was ${was.level} (no 'weakened' reason)`);
  }
  if (fate.narrowed === undefined) {
    const reachNow = reachOf(live, carrier);
    for (const [probe, activities] of reachOf(baseline, id)) {
      const lost = activities.filter((activity) => !(reachNow.get(probe) ?? []).includes(activity));
      if (lost.length > 0) {
        problems.push(`${id}: ${carrier} no longer reaches ${lost.join(' ')} at ${probe}`);
      }
    }
  }
  return problems;
}

let live: Capture;

beforeAll(async () => {
  live = await capture();
  if (process.env['ROGO_WRITE_DELIVERY_BASELINE'] === '1') {
    writeFileSync(BASELINE_FILE, compactJson(live));
  }
});

describe('what each activity is delivered from Rogo’s catalog', () => {
  it('matches the live capture recorded in current.txt', async () => {
    await expect(render(live)).toMatchFileSnapshot(CURRENT_FILE);
  });

  it('gives every baseline obligation a fate, and names no obligation the baseline lacks', () => {
    expect(existsSync(BASELINE_FILE)).toBe(true);
    const baseline = captureSchema.parse(JSON.parse(readFileSync(BASELINE_FILE, 'utf8')));
    const mapping = mappingSchema.parse(JSON.parse(readFileSync(MAPPING_FILE, 'utf8')));
    const baselineIds = new Set(Object.keys(baseline.obligations));
    const mappedIds = new Set(Object.keys(mapping));
    expect([...baselineIds].filter((id) => !mappedIds.has(id))).toEqual([]);
    expect([...mappedIds].filter((id) => !baselineIds.has(id))).toEqual([]);
  });

  it('keeps each obligation’s strength and reach, or says why not', () => {
    const baseline = captureSchema.parse(JSON.parse(readFileSync(BASELINE_FILE, 'utf8')));
    const mapping = mappingSchema.parse(JSON.parse(readFileSync(MAPPING_FILE, 'utf8')));
    const problems = Object.entries(mapping).flatMap(([id, fate]) =>
      fateProblems(id, fate, baseline, live),
    );
    expect(problems).toEqual([]);
  });
});
