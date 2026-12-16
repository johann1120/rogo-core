// cr:test seeds (_plans/cr-test-seeds.md) — capture a read-only checkpoint of
// a scenario at a CR-level boundary; instantiate a brand-new CR from one.
// Dev-only surface, reached through /dev/seeds; the adapter owns the store
// under DATA_DIR, the git bundle and the record re-keying.

import type { CrProgressState } from '@rogo/api-schemas';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import type { SeedClassification } from '../seeds/classify.js';
import type {
  SeedJudgement,
  SeedLocation,
  SeedManifest,
  SeedQualityCheck,
} from '../seeds/manifest.js';

export interface CaptureSeedInput {
  changeRequestId: string;
  // The boundary name (`plan_review`, `solution_architect`, …).
  step: string;
  // The scenario the seed is filed under and fingerprinted against, and the
  // target repository it belongs to (`scripts/scenarios/<repo>/<scenario>.json`).
  repo: string;
  scenario: string;
}

export interface CaptureSeedResult {
  ref: SeedLocation;
  dir: string;
  manifest: SeedManifest;
}

export interface InstantiateSeedInput {
  repo: string;
  scenario: string;
  step: string;
}

export interface InstantiateSeedResult {
  changeRequest: ChangeRequest;
  manifest: SeedManifest;
  classification: SeedClassification;
}

export interface SeedListing {
  ref: SeedLocation;
  dir: string;
  manifest: SeedManifest;
  classification: SeedClassification;
}

export class SeedExistsError extends Error {
  constructor(
    readonly ref: SeedLocation,
    readonly dir: string,
    readonly capturedAt: string,
    readonly fromCrNumber: number,
  ) {
    super(
      `seed ${ref.scenario}@${ref.step} exists: ${dir} (captured ${capturedAt} from CR-${String(fromCrNumber)})`,
    );
    this.name = 'SeedExistsError';
  }
}

export class SeedNotFoundError extends Error {
  constructor(readonly ref: SeedLocation) {
    super(`no seed ${ref.scenario}@${ref.step} — run the scenario once with --seed`);
    this.name = 'SeedNotFoundError';
  }
}

export class SeedStaleError extends Error {
  constructor(
    readonly ref: SeedLocation,
    readonly classification: SeedClassification,
  ) {
    super(
      `seed ${ref.scenario}@${ref.step} is hard-stale: ${classification.hard.join('; ')} — ` +
        `pnpm cr:seed rm ${ref.scenario}@${ref.step}, then a run with --seed recreates it`,
    );
    this.name = 'SeedStaleError';
  }
}

export class SeedRejectedError extends Error {
  constructor(
    readonly ref: SeedLocation,
    readonly checks: SeedQualityCheck[],
    readonly judge: SeedJudgement | null,
  ) {
    const failed = checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`);
    const judged = judge?.verdict === 'reject' ? judge.reasons.map((r) => `judge: ${r}`) : [];
    super(`seed ${ref.scenario}@${ref.step} not written: ${[...failed, ...judged].join(' | ')}`);
    this.name = 'SeedRejectedError';
  }
}

// The CR cannot be cut at this boundary (not started, not there yet, or a
// boundary the definition does not have).
export class SeedNotCapturableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedNotCapturableError';
  }
}

export interface ISeedService {
  capture(input: CaptureSeedInput): Promise<CaptureSeedResult>;
  instantiate(input: InstantiateSeedInput): Promise<InstantiateSeedResult>;
  // What `/dev/seeds/:crId/start` hands the workflow for a CR this service
  // instantiated; null for a CR that was not.
  seedInputFor(changeRequestId: string): Promise<CrProgressState | null>;
  list(): Promise<SeedListing[]>;
  remove(ref: SeedLocation): Promise<boolean>;
}

let _impl: ISeedService | undefined;

export function registerSeedService(impl: ISeedService): void {
  _impl = impl;
}

export function getSeedService(): ISeedService {
  if (!_impl) {
    throw new Error('ISeedService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetSeedService(): void {
  _impl = undefined;
}
