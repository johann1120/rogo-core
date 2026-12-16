// The table runner behind the web's helper-family baseline (_plans/one-citation-reader-and-shared-helpers.md,
// Phase 0, step 0.1). Each `*.spec.ts` beside this file is one family — truncation and first lines,
// markdown, Rogo's own records, plurals, list joining, durations, error messages, `isRecord`,
// slugs — and each row of its table is one SITE: `site(id, cases, run)`, where `id` is
// `<repo-relative file>:<function>` and `run` maps one input of the family's fixed set to that
// site's output. The outputs of every row over every input are stored in
// `test/fixtures/helper-baseline/<family>.json` and compared with `toEqual`.
//
// Today `run` calls the current copy: an exported one is imported, a module-private one (or one in a
// component module, which a node spec does not load) is cut out of its file by `extractFunction`.
// When a later phase deletes a copy, its row's `run` switches to the shared helper
// (`@rogo/api-schemas/primitives`) with that site's own parameters — its bound, its noun, its
// fallback — and the stored outputs must still match. A row whose stored output changes is either
// an intended change the phase lists (update the fixture with it) or a bug.
//
// `ROGO_BASELINE_WRITE=1 pnpm --filter @rogo/web exec vitest run test/unit/helper-baseline` rewrites
// every fixture from what the rows compute now (and formats it with Biome); without it nothing is
// written. A filtered run (`-t`) never writes: a fixture is only replaced whole.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from this folder and a family name */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterAll } from 'vitest';

import { extractFunction } from '../../../../api/test/_helpers/extract-function';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../fixtures/helper-baseline/', import.meta.url));
const WRITE = process.env['ROGO_BASELINE_WRITE'] === '1';

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

/** A family's inputs, by a stable name: the fixture's keys under each site. */
export type Cases<I> = Readonly<Record<string, I>>;

export interface Site {
  readonly id: string;
  readonly outputs: () => Promise<Record<string, Json>>;
}

// A run of one code unit this long or longer is stored as `{ repeat, times }`, so a bound of 8000
// stores as a few lines instead of 8000 characters. Lossless: `toEqual` still compares every unit.
const LONG = 200;
const RUN = 16;

// eslint-disable-next-line sonarjs/function-return-type -- a short text as itself, a long one as its runs
function compactString(text: string): Json {
  if (text.length <= LONG) return text;
  const parts: Json[] = [];
  let plain = '';
  let at = 0;
  while (at < text.length) {
    const unit = text.charAt(at);
    let end = at + 1;
    while (end < text.length && text.charAt(end) === unit) end += 1;
    if (end - at >= RUN) {
      if (plain !== '') parts.push(plain);
      plain = '';
      parts.push({ repeat: unit, times: end - at });
    } else {
      plain += text.slice(at, end);
    }
    at = end;
  }
  if (plain !== '') parts.push(plain);
  return { long: parts };
}

/** A value as the fixture stores it: JSON, with `undefined`, non-finite numbers and errors named. */
// eslint-disable-next-line sonarjs/function-return-type -- a fixture value is JSON of whatever shape the copy answered
function toJson(value: unknown): Json {
  if (value === undefined) return { $: 'undefined' };
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return compactString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : { $: String(value) };
  if (typeof value !== 'object') return { $: typeof value };
  if (Array.isArray(value)) return value.map((item: unknown) => toJson(item));
  const fields = Object.entries(value).map(([key, item]): [string, Json] => [key, toJson(item)]);
  if (value instanceof Error) {
    return { $error: value.name, message: toJson(value.message), ...Object.fromEntries(fields) };
  }
  return Object.fromEntries(fields);
}

// A copy that can no longer be cut out of its file: the row fails, it is never stored as an answer.
class CopyNotFound extends Error {
  override readonly name = 'CopyNotFound';
}

/**
 * One row: `run` over every case, a throw stored as what it threw — except a copy that is gone,
 * which fails the row (and so never reaches a rewritten fixture).
 */
export function site<I>(id: string, cases: Cases<I>, run: (input: I) => unknown): Site {
  return {
    id,
    outputs: async () => {
      const out: Record<string, Json> = {};
      for (const [name, input] of Object.entries(cases)) {
        try {
          // eslint-disable-next-line security/detect-object-injection -- a case name of our own table
          out[name] = toJson(await run(input));
        } catch (error) {
          if (error instanceof CopyNotFound) throw error;
          const threw = error instanceof Error ? `${error.name}: ${error.message}` : 'a non-Error';
          // eslint-disable-next-line security/detect-object-injection -- a case name of our own table
          out[name] = { $threw: threw };
        }
      }
      return out;
    },
  };
}

/**
 * A module-private copy, cut out of its file: `id` is `<repo-relative file>:<function>`, as the
 * row names it. Extracted on first call, so a copy a later phase deletes fails its own row only.
 * `provide` hands in what it reaches through a non-builtin import.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the row states the copy's signature; nothing else can
export function cut<F extends (...args: never[]) => unknown>(
  id: string,
  provide: Readonly<Record<string, unknown>> = {},
): F {
  const at = id.lastIndexOf(':');
  const file = path.join(REPO, id.slice(0, at));
  const name = id.slice(at + 1);
  let extracted: F | undefined;
  const lazy = (...args: Parameters<F>): unknown => {
    try {
      extracted ??= extractFunction<F>(file, name, provide);
    } catch (error) {
      const why = errorMessage(error, 'it could not be cut out');
      throw new CopyNotFound(
        `${id}: ${why} — provide what it imports, or switch the row to the shared helper`,
        {
          cause: error,
        },
      );
    }
    return extracted(...args);
  };
  return lazy as unknown as F;
}

export interface Baseline {
  readonly sites: readonly Site[];
  /** The table's site ids, sorted. */
  readonly ids: () => string[];
  /** The stored file's site ids, sorted; when writing, the table's, each once. */
  readonly storedIds: () => string[];
  /**
   * What a row answers now and what is stored for it. When writing, the answer is captured and
   * handed back as the stored one; a row with nothing stored gets a note saying how to store it.
   */
  readonly outputs: (row: Site) => Promise<{ readonly now: Json; readonly stored: Json }>;
}

const byName = (a: string, b: string): number => a.localeCompare(b);

/** One family's table against `<family>.json`; with `ROGO_BASELINE_WRITE=1`, the file rewritten. */
export function baseline(family: string, sites: readonly Site[]): Baseline {
  const file = path.join(FIXTURES, `${family}.json`);
  const stored = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, Json>>)
    : {};
  const captured = new Map<string, Record<string, Json>>();

  afterAll(() => {
    if (!WRITE || captured.size !== sites.length) return;
    const ordered = Object.fromEntries(sites.map((row) => [row.id, captured.get(row.id) ?? {}]));
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(file, `${JSON.stringify(ordered, null, 2)}\n`);
    execFileSync(path.join(REPO, 'node_modules/.bin/biome'), ['format', '--write', file], {
      cwd: REPO,
      stdio: 'ignore',
    });
  });

  return {
    sites,
    ids: () => sites.map((row) => row.id).toSorted(byName),
    storedIds: () =>
      WRITE
        ? [...new Set(sites.map((row) => row.id))].toSorted(byName)
        : Object.keys(stored).toSorted(byName),
    outputs: async (row) => {
      const now = await row.outputs();
      if (WRITE) {
        captured.set(row.id, now);
        return { now, stored: now };
      }
      const kept = Object.hasOwn(stored, row.id) ? stored[row.id] : undefined;
      return {
        now,
        stored: kept ?? {
          $missing: `nothing stored for ${row.id}: run with ROGO_BASELINE_WRITE=1`,
        },
      };
    },
  };
}
