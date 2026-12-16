// Model rates (CR-14): the USD-per-token rates a subscription request is priced at, as an
// API-equivalent estimate at standard base rates. Pure. Three facts feed it:
//   - the reviewed snapshot (`infrastructure/providers/rates-snapshot.json`), written only by
//     `pnpm prices:refresh` and read once per process;
//   - an operator's override for an exact model id (`models.model_rate_overrides`);
//   - the models the catalog runs on a subscription that reports no USD figure of its own — the
//     ones the snapshot must cover. Both inputs are injected, so no harness id is named here.
//
// A model's effective rates are its override, else its snapshot row, else none. Matching is
// exact and case-sensitive. Rates are canonical decimal strings until they are priced, so the
// file, the table and the wire hold the same digits.

import {
  canonicalDecimal,
  MODEL_RATE_UNIT,
  type ModelRateOrigin,
  type ModelRateSnapshot,
  type ModelTokenRates,
  modelRateIdSchema,
  modelRateSnapshotSchema,
  tokenRateSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

import type { TokenRates } from './request-cost.js';

export const RATES_SNAPSHOT_VERSION = 1;

// One snapshot row: an exact model id with the rates its source lists for it.
export interface SnapshotRateRow extends ModelRateSnapshot {
  readonly model: string;
}

export interface RatesSnapshotDocument {
  readonly version: typeof RATES_SNAPSHOT_VERSION;
  readonly unit: typeof MODEL_RATE_UNIT;
  readonly rows: readonly SnapshotRateRow[];
}

// An override as stored: complete rates, and who saved them when.
export interface StoredRateOverride extends ModelTokenRates {
  readonly model: string;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

// Why a snapshot was refused; the count of issues goes with it, never their text.
export type SnapshotReasonCode =
  | 'not_found'
  | 'unreadable'
  | 'not_json'
  | 'malformed'
  | 'duplicate';

export type ParsedSnapshot =
  | { readonly ok: true; readonly document: RatesSnapshotDocument }
  | { readonly ok: false; readonly reasonCode: SnapshotReasonCode; readonly issues: string[] };

// ── Decimal strings ──────────────────────────────────────────────────────────

// A number as the canonical decimal string it prints as, exponent expanded (`1e-7` →
// `0.0000001`); null for a negative or non-finite number.
export function decimalOfNumber(value: number): string | null {
  if (!Number.isFinite(value) || value < 0) return null;
  const [mantissa = '', exponent] = String(value).split('e');
  if (exponent === undefined) return canonicalDecimal(mantissa);
  const [whole = '', fraction = ''] = mantissa.split('.');
  const digits = `${whole}${fraction}`;
  const point = whole.length + Number(exponent);
  if (point <= 0) return canonicalDecimal(`0.${'0'.repeat(-point)}${digits}`);
  if (point >= digits.length) {
    return canonicalDecimal(`${digits}${'0'.repeat(point - digits.length)}`);
  }
  return canonicalDecimal(`${digits.slice(0, point)}.${digits.slice(point)}`);
}

// A rate string as a stored rate: canonical, within scale and bounds; else null.
export function tokenRateOf(text: string): string | null {
  const canonical = canonicalDecimal(text);
  if (canonical === null) return null;
  return tokenRateSchema.safeParse(canonical).success ? canonical : null;
}

// ── The snapshot document ────────────────────────────────────────────────────

function realDate(text: string): boolean {
  const date = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

const snapshotRowSchema = modelRateSnapshotSchema.extend({ model: modelRateIdSchema });

const snapshotDocumentSchema = z.strictObject({
  version: z.literal(RATES_SNAPSHOT_VERSION),
  unit: z.literal(MODEL_RATE_UNIT),
  rows: z.array(snapshotRowSchema),
});

// The whole document, or nothing: one bad row refuses it all, as does a duplicate model id or an
// `asOf` that is not a real date or is later than `today` (YYYY-MM-DD).
export function parseRatesSnapshot(raw: unknown, today: string): ParsedSnapshot {
  const parsed = snapshotDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reasonCode: 'malformed',
      issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }
  const issues: string[] = [];
  const seen = new Set<string>();
  let duplicate = false;
  for (const [index, row] of parsed.data.rows.entries()) {
    if (seen.has(row.model)) {
      duplicate = true;
      issues.push(`rows.${String(index)}.model: '${row.model}' is listed twice`);
    }
    seen.add(row.model);
    if (!realDate(row.asOf)) issues.push(`rows.${String(index)}.asOf: not a real date`);
    else if (row.asOf > today) issues.push(`rows.${String(index)}.asOf: later than ${today}`);
  }
  if (issues.length > 0)
    return { ok: false, reasonCode: duplicate ? 'duplicate' : 'malformed', issues };
  return { ok: true, document: parsed.data };
}

// ── The models that need a rate ──────────────────────────────────────────────

export interface RatedProfile {
  readonly model: string | null;
  readonly authMode: string | null;
}

// Every model a profile runs on a subscription whose harness reports no USD figure of its own,
// sorted and once each. `isUsdMetered` is the harness's declared capability, passed in by the
// caller, so nothing here knows which harness is which.
export function neededRateModels<P extends RatedProfile>(
  profiles: readonly P[],
  isUsdMetered: (profile: P) => boolean,
): string[] {
  const needed = new Set<string>();
  for (const profile of profiles) {
    if (profile.authMode !== 'subscription' || profile.model === null) continue;
    if (isUsdMetered(profile)) continue;
    needed.add(profile.model);
  }
  return [...needed].toSorted((a, b) => a.localeCompare(b));
}

// ── Effective rates ──────────────────────────────────────────────────────────

export type EffectiveRates =
  | { readonly origin: Exclude<ModelRateOrigin, 'none'>; readonly rates: ModelTokenRates }
  | { readonly origin: 'none'; readonly rates: null };

function ratesOf(rates: ModelTokenRates): ModelTokenRates {
  return { prompt: rates.prompt, completion: rates.completion, cacheRead: rates.cacheRead };
}

export function effectiveRates(
  snapshot?: SnapshotRateRow,
  override?: StoredRateOverride,
): EffectiveRates {
  if (override !== undefined) return { origin: 'override', rates: ratesOf(override) };
  if (snapshot !== undefined) return { origin: 'snapshot', rates: ratesOf(snapshot) };
  return { origin: 'none', rates: null };
}

function refuseChange(): never {
  throw new TypeError('model rates: a batch answer cannot be changed');
}

// A batch's rates by exact model id that nothing can change: frozen, its own rates frozen, and
// `set`, `delete` and `clear` refused.
export function frozenRates(
  entries: Iterable<readonly [string, TokenRates]>,
): ReadonlyMap<string, TokenRates> {
  const map = new Map<string, TokenRates>();
  for (const [model, rates] of entries) map.set(model, Object.freeze({ ...rates }));
  Object.defineProperties(map, {
    set: { value: refuseChange },
    delete: { value: refuseChange },
    clear: { value: refuseChange },
  });
  return Object.freeze(map);
}

// Decimal rates as the pricer's numbers. There is no flat per-request charge at these rates.
export function toTokenRates(rates: ModelTokenRates): TokenRates {
  return {
    prompt: Number(rates.prompt),
    completion: Number(rates.completion),
    cacheRead: rates.cacheRead === null ? null : Number(rates.cacheRead),
    request: 0,
  };
}
