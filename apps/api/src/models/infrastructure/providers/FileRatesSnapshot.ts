// The rate snapshot (CR-14) from `rates-snapshot.json`, beside this module in the source tree.
// Found by walking up from this module's own file — the checkout runs it from `src/…`, the image
// from `dist/src/…` with `src/` beside `dist/` — never by counting levels. Read once per process,
// on the first ask, and kept: a deployed process prices with the bytes it shipped with, and a
// new snapshot arrives with the next deploy.
//
// A missing, unreadable or invalid file answers no rows and logs `models.rates_snapshot.invalid`
// once, with how many issues and why — never the issues' text or the file's content.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Logger } from 'pino';

import { getLogger } from '../../../logger.js';
import { parseRatesSnapshot, type SnapshotReasonCode } from '../../core/domain/model-rates.js';
import type { IRatesSnapshot, RatesSnapshotRead } from '../../core/ports/RatesSnapshot.port.js';

export const RATES_SNAPSHOT_FILE = 'rates-snapshot.json';
// Where the file sits under the api's root: what an ancestor of `dist/src/…` holds.
const FROM_API_ROOT = path.join(
  'src',
  'models',
  'infrastructure',
  'providers',
  RATES_SNAPSHOT_FILE,
);

// The snapshot file for a module at `from` (a file URL or a path): beside it, else under an
// ancestor's `src/models/infrastructure/providers/`. Null when there is none up to the root.
export function findRatesSnapshot(from: string): string | null {
  const start = from.startsWith('file:') ? fileURLToPath(from) : from;
  let dir = path.dirname(start);
  const beside = path.join(dir, RATES_SNAPSHOT_FILE);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name beside this module.
  if (existsSync(beside)) return beside;
  for (;;) {
    const candidate = path.join(dir, FROM_API_ROOT);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed path under an ancestor of this module.
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export interface FileRatesSnapshotOptions {
  // The file to read; found from this module when absent.
  readonly file?: string | null;
  readonly readFile?: (file: string) => string;
  readonly today?: () => string;
  readonly logger?: Pick<Logger, 'warn'>;
}

const NO_ROWS: RatesSnapshotRead = Object.freeze({ valid: false, rows: Object.freeze([]) });

export class FileRatesSnapshot implements IRatesSnapshot {
  private loaded: RatesSnapshotRead | null = null;

  constructor(private readonly options: FileRatesSnapshotOptions = {}) {}

  read(): RatesSnapshotRead {
    this.loaded ??= this.load();
    return this.loaded;
  }

  private load(): RatesSnapshotRead {
    const file =
      this.options.file === undefined ? findRatesSnapshot(import.meta.url) : this.options.file;
    if (file === null) return this.invalid('not_found', 1);
    let text: string;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the snapshot file found above, never caller input.
      text = (this.options.readFile ?? ((f) => readFileSync(f, 'utf8')))(file);
    } catch {
      // silent-catch-ok: the failure is logged below by its reason code, without the path's error text
      return this.invalid('unreadable', 1);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      // silent-catch-ok: a file that is not JSON is logged below as not_json
      return this.invalid('not_json', 1);
    }
    const today = (this.options.today ?? (() => new Date().toISOString().slice(0, 10)))();
    const parsed = parseRatesSnapshot(raw, today);
    if (!parsed.ok) return this.invalid(parsed.reasonCode, parsed.issues.length);
    return Object.freeze({ valid: true, rows: Object.freeze([...parsed.document.rows]) });
  }

  private invalid(reasonCode: SnapshotReasonCode, issues: number): RatesSnapshotRead {
    (this.options.logger ?? getLogger()).warn(
      { issues, reasonCode },
      'models.rates_snapshot.invalid',
    );
    return NO_ROWS;
  }
}
