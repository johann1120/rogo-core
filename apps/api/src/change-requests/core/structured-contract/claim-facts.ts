// The facts a submission's claims are checked on (verified-review-cycle 2.2), resolved at submit
// for ANY doer whose adapter states claims (`claimsOf`) — nothing here knows an activity. The checks
// themselves are pure (`checkClaim`, `shared/core/domain/citation/claim-checks.ts`); this is the
// one place their inputs are read, so the submit gate and the review bench (`claims-deterministic`)
// check a claim on the same facts:
//
//   files          each claim's subject; a `setting`'s `path:line` places; a `command`'s
//                  `package.json` chain (the subject's folder up to the root) and its script's
//                  entry file — read through the submit's reader under the claims' own cap
//                  (`MAX_CLAIM_FILES`, `SubmitReader.budget`), never past it: what the cap cuts is
//                  `over_file_cap`, the claim's to report, not read some other way
//   settings       a `setting` key's default as the TARGET worktree declares it: in the claim's
//                  subject or one of its places, else in the worktree's settings registry
//                  (`SETTINGS_REGISTRY_DIRS`) — its `<group>.ts` first, then the rest — read under a
//                  cap of its own, so a lookup never spends a claim's budget. Declared nowhere in a
//                  registry read whole: `{ declared: false }`. No registry, or one not read whole:
//                  `'unknown'`
//   packageScripts each `package.json` read, by path (`parsePackageScriptsRead`); one that is there
//                  but cannot be read or parsed is `'unknown'`
//   areas          an `area` claim's path in the worktree's code map (`resolveLabels`, spec files
//                  included), with the policy file that gives it; no map, or one that does not
//                  compile: `'unknown'`
//   knownFacts     the run's accepted known facts (verified-review-cycle 10.2), as it was handed
//                  them on its gate context (`KNOWN_FACTS_KEY`): a `doc_fact` claim on a facts
//                  document is checked against them, before its file lands and after
//
// A check that could not settle a claim because a file it needed was not read (`missing_input`,
// `fact_unknown`) is reported as that read's failure (`claimOutcomeOf`): the cap, or why the file
// could not be read — never as the doer's claim being wrong.
//
// The facts ride on the gate context (`CLAIM_FACTS_KEY`), put on by the submit's judgement
// (`build-config.ts` `judgedGateContext`) and read by the claim rule (`claim-rule.ts`) — never
// through a port.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { dirOf, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import {
  governingPolicy,
  resolveLabels,
} from '../../../governance/core/code-map-driven-governance/labels.js';
import type {
  AreaFact,
  ClaimCheck,
  ClaimFileRead,
  ClaimInputs,
  ClaimToCheck,
  KnownFactText,
  PackageScriptsFact,
  SettingFact,
} from '../../../shared/core/domain/citation/index.js';
import {
  checkClaim,
  parseLocator,
  scriptEntryOf,
  settingDefaultIn,
} from '../../../shared/core/domain/citation/index.js';
import { parsePackageScriptsRead } from '../domain/required-verification-facts.js';
import type { SubmitReader, WorktreeFileRead } from './worktree-read.js';

/** A claim the facts are resolved for: the checks' shape, with the id it is reported by. */
export interface ClaimForFacts extends ClaimToCheck {
  readonly id: string;
}

/** What the checks read, and which reads each claim's check stands on. */
export interface ClaimFacts {
  readonly inputs: ClaimInputs;
  /** Per claim id, the repo paths read for it, in the order read (the subject first). */
  readonly needs: ReadonlyMap<string, readonly string[]>;
}

// Where a repository declares its settings registry: one `defineSetting({ key, default })` per
// setting, a key's group (`workflow` of `workflow.agentStep.maximumAttempts`) usually its file.
// Rogo's own layout; a repository without one has its `setting` claims settled only on the files
// the claim names.
export const SETTINGS_REGISTRY_DIRS: readonly string[] = [
  'apps/api/src/platform/core/domain/settings',
];
// The registry lookup's own cap: a registry is a few dozen files.
export const MAX_SETTINGS_REGISTRY_FILES = 80;

const REGISTRY_FILE_RE = /\.[cm]?[jt]s$/u;

export interface ClaimFactSources {
  /** The claims' reader: the submit's reader under the claims' own cap. */
  readonly reader: SubmitReader;
  /** The worktree's compiled code map, or null when it has none or it cannot be compiled. */
  readonly areaIndex?: () => Promise<CompiledAreaIndex | null>;
  /**
   * The accepted known facts, by the path of the document they are written to (verified-review-
   * cycle 10.2): what a `doc_fact` claim on that document is checked against — data the run was
   * handed (`KNOWN_FACTS_KEY` on its gate context), never read here.
   */
  readonly knownFacts?: ReadonlyMap<string, readonly KnownFactText[]>;
}

/** Every fact `claims`' checks read, read once (see the file header). */
export async function resolveClaimFacts(
  claims: readonly ClaimForFacts[],
  sources: ClaimFactSources,
): Promise<ClaimFacts> {
  const { reader } = sources;
  const needs = new Map<string, string[]>();
  const need = (claim: ClaimForFacts, path: string): void => {
    const list = needs.get(claim.id) ?? [];
    if (!list.includes(path)) list.push(path);
    needs.set(claim.id, list);
  };

  // 1. Every claim's subject (an area claim reads none), a setting's places, a command's chain.
  for (const claim of claims) {
    for (const path of firstReadsOf(claim)) need(claim, path);
  }
  const reads = new Map<string, WorktreeFileRead>();
  await readInto(reader, uniquePaths(claims, needs), reads);

  // 2. A command's script entry, once its package.json says which script runs it — followed
  // through pnpm's hand-off to another workspace package (`scriptEntryOf`), each package.json and
  // workspace file it asks for read under the same budget, a bounded number of rounds.
  const entries = await readScriptEntries(claims, reader, reads, need);
  const packageScripts = packageScriptsOf(reads);
  const files = filesOf(claims, needs, reads, entries);

  const settings = await settingFactsOf(claims, reads, sources);
  const areas = await areaFactsOf(claims, sources);
  const knownFacts = sources.knownFacts;
  return {
    inputs: {
      files,
      ...(settings.size > 0 && { settings }),
      ...(packageScripts.size > 0 && { packageScripts }),
      ...(areas.size > 0 && { areas }),
      ...(knownFacts !== undefined && knownFacts.size > 0 && { knownFacts }),
    },
    needs,
  };
}

// Step 2: each command claim's script entry read, round by round — what each round's
// `entryReadsOf` asks for, every path recorded as a read the claim needed. The entries followed,
// by claim id.
async function readScriptEntries(
  claims: readonly ClaimForFacts[],
  reader: SubmitReader,
  reads: Map<string, WorktreeFileRead>,
  need: (claim: ClaimForFacts, path: string) => void,
): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  const byId = new Map(claims.map((claim) => [claim.id, claim]));
  for (let round = 0; round < ENTRY_READ_ROUNDS; round += 1) {
    const wanted = entryReadsOf(claims, reads, entries);
    for (const [claimId, paths] of wanted) {
      const claim = byId.get(claimId);
      if (claim !== undefined) for (const path of paths) need(claim, path);
    }
    const todo = [...new Set([...wanted.values()].flat())].filter((path) => !reads.has(path));
    if (todo.length === 0) break;
    await readInto(reader, todo, reads);
  }
  return entries;
}

// How many rounds of reads a script's hand-off may take: the workspace file and root, the
// candidate package.json files, the entry — and one more for a script that hands on again.
const ENTRY_READ_ROUNDS = 5;

// Per command claim stating a flag, what its script's entry still needs read: the entry itself
// once it is known (recorded in `entries`, the path this resolver followed to), else the
// package.json and workspace files the hand-off asks for. A claim whose entry was read, or that
// has none to follow, needs nothing.
function entryReadsOf(
  claims: readonly ClaimForFacts[],
  reads: ReadonlyMap<string, WorktreeFileRead>,
  entries: Map<string, string>,
): Map<string, string[]> {
  const facts = {
    files: new Map([...reads].map(([path, read]) => [path, claimFileReadOf(read)])),
    packageScripts: packageScriptsOf(reads),
  };
  const wanted = new Map<string, string[]>();
  for (const claim of claims) {
    if (claim.kind !== 'command') continue;
    const run = entryOfClaim(claim, facts);
    if (run === null) continue;
    if (run.kind === 'read') wanted.set(claim.id, [...run.paths]);
    if (run.kind === 'entry') {
      entries.set(claim.id, run.path);
      wanted.set(claim.id, [run.path]);
    }
  }
  return wanted;
}

// Every read a claim needed, as the checks take it. A script entry that is not there is left out:
// the check would refute the claim on a path this resolver guessed (`<package dir>/<token>`), not
// one the claim named.
function filesOf(
  claims: readonly ClaimForFacts[],
  needs: ReadonlyMap<string, readonly string[]>,
  reads: ReadonlyMap<string, WorktreeFileRead>,
  entries: ReadonlyMap<string, string>,
): Map<string, ClaimFileRead> {
  const files = new Map<string, ClaimFileRead>();
  for (const claim of claims) {
    const guessed = entries.get(claim.id);
    for (const path of needs.get(claim.id) ?? []) {
      const read = reads.get(path);
      if (read === undefined) continue;
      if (path === guessed && path !== subjectOf(claim) && read.notChecked === 'absent') continue;
      files.set(path, claimFileReadOf(read));
    }
  }
  return files;
}

/**
 * The claim's check on the facts, with a check the facts could not feed (`missing_input`,
 * `fact_unknown`) reported as the read that failed it: the first of the claim's own reads that
 * was refused by the cap or could not be read. Never throws: a check that throws is
 * `missing_input` (logged by the caller's rule).
 */
export function claimOutcomeOf(claim: ClaimForFacts, facts: ClaimFacts): ClaimCheck {
  const check = checkClaim(claim, facts.inputs);
  if (
    check.outcome !== 'undeterminable' ||
    (check.why !== 'missing_input' && check.why !== 'fact_unknown')
  ) {
    return check;
  }
  for (const path of facts.needs.get(claim.id) ?? []) {
    const read = facts.inputs.files?.get(path);
    if (read !== undefined && read.read !== 'ok' && read.read !== 'absent') {
      return { outcome: 'unreadable', path, why: read.read };
    }
  }
  return check;
}

// ── the gate context ─────────────────────────────────────────────────────────

/** The gate context's key the claim facts ride on. */
export const CLAIM_FACTS_KEY = 'claimFacts';

/** The context with the claims' facts on it; a context that is not an object stays as it was. */
export function withClaimFacts<TGateCtx>(ctx: TGateCtx, facts: ClaimFacts): TGateCtx {
  if (ctx === null || typeof ctx !== 'object') return ctx;
  return { ...ctx, [CLAIM_FACTS_KEY]: facts };
}

/** The gate context's key the run's accepted known facts ride on (verified-review-cycle 10.2). */
export const KNOWN_FACTS_KEY = 'knownFacts';

/** The context with the run's known facts on it; none, or a context not an object: as it was. */
export function withKnownFactTexts<TGateCtx>(
  ctx: TGateCtx,
  facts: ReadonlyMap<string, readonly KnownFactText[]> | undefined,
): TGateCtx {
  if (facts === undefined || facts.size === 0) return ctx;
  if (ctx === null || typeof ctx !== 'object') return ctx;
  return { ...ctx, [KNOWN_FACTS_KEY]: facts };
}

/** The run's known facts on a gate context; undefined when it was handed none. */
export function knownFactTextsOn(
  ctx: unknown,
): ReadonlyMap<string, readonly KnownFactText[]> | undefined {
  if (ctx === null || typeof ctx !== 'object') return undefined;
  const facts: unknown = new Map(Object.entries(ctx)).get(KNOWN_FACTS_KEY);
  return facts instanceof Map
    ? (facts as ReadonlyMap<string, readonly KnownFactText[]>)
    : undefined;
}

/** The claims' facts on a gate context; undefined when none were resolved (nothing was read). */
export function claimFactsOf(ctx: unknown): ClaimFacts | undefined {
  if (ctx === null || typeof ctx !== 'object') return undefined;
  const facts: unknown = new Map(Object.entries(ctx)).get(CLAIM_FACTS_KEY);
  return isClaimFacts(facts) ? facts : undefined;
}

function isClaimFacts(value: unknown): value is ClaimFacts {
  return (
    value !== null &&
    typeof value === 'object' &&
    'inputs' in value &&
    'needs' in value &&
    value.needs instanceof Map
  );
}

// ── what each kind reads ─────────────────────────────────────────────────────

function subjectOf(claim: ClaimToCheck): string | null {
  const path = normalizeRepoPath(claim.subject.path);
  return path === null || path === '' ? null : path;
}

// The reads a claim's check needs before anything is known: its subject (none for `area`, whose
// fact is the code map's), a `setting`'s places, a `command`'s package.json chain.
function firstReadsOf(claim: ClaimToCheck): string[] {
  const subject = subjectOf(claim);
  if (subject === null || claim.kind === 'area') return [];
  if (claim.kind === 'setting') return [subject, ...placesOf(claim)];
  if (claim.kind === 'command') return [subject, ...packageChainOf(subject)];
  return [subject];
}

// The repo paths a claim's `path:line` places name, the subject's own left out.
function placesOf(claim: ClaimToCheck): string[] {
  const subject = subjectOf(claim);
  const paths: string[] = [];
  for (const text of claim.locators ?? []) {
    const locator = parseLocator(text);
    if (locator.path === null || locator.path === '' || locator.bare === true) continue;
    const path = locator.path;
    if (path !== subject && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

// Every package.json from the subject's folder up to the root, nearest first.
function packageChainOf(subject: string): string[] {
  const chain: string[] = [];
  for (let dir = dirOf(subject); ; dir = dirOf(dir)) {
    chain.push(dir === '' ? 'package.json' : `${dir}/package.json`);
    if (dir === '') return chain;
  }
}

function uniquePaths(
  claims: readonly ClaimForFacts[],
  needs: ReadonlyMap<string, readonly string[]>,
): string[] {
  return [...new Set(claims.flatMap((claim) => needs.get(claim.id) ?? []))];
}

async function readInto(
  reader: SubmitReader,
  paths: readonly string[],
  into: Map<string, WorktreeFileRead>,
): Promise<void> {
  const todo = paths.filter((path) => !into.has(path));
  if (todo.length === 0) return;
  for (const read of await reader.read(todo)) into.set(read.path, read);
}

function claimFileReadOf(read: WorktreeFileRead): ClaimFileRead {
  if (read.content !== null) return { read: 'ok', content: read.content };
  const why = read.notChecked ?? 'unreadable';
  return why === 'absent' ? { read: 'absent' } : { read: why };
}

// Every package.json read: its scripts, `'unknown'` for one that is there and could not be read
// or parsed. One not there is left out (the chain skips it).
function packageScriptsOf(
  reads: ReadonlyMap<string, WorktreeFileRead>,
): Map<string, PackageScriptsFact> {
  const scripts = new Map<string, PackageScriptsFact>();
  for (const [path, read] of reads) {
    if (path !== 'package.json' && !path.endsWith('/package.json')) continue;
    if (read.notChecked === 'absent') continue;
    if (read.content === null) {
      scripts.set(path, 'unknown');
      continue;
    }
    const parsed = parsePackageScriptsRead(read.content);
    scripts.set(path, parsed.error === undefined ? parsed.scripts : 'unknown');
  }
  return scripts;
}

// The file a command claim's script runs (`scriptEntryOf`, from the package.json that owns the
// script), or what must be read to know it. Null when the claim states no flag (only the script's
// presence is checked) or no package.json in the chain has the script.
function entryOfClaim(
  claim: ClaimToCheck,
  facts: {
    files: ReadonlyMap<string, ClaimFileRead>;
    packageScripts: ReadonlyMap<string, PackageScriptsFact>;
  },
): ReturnType<typeof scriptEntryOf> | null {
  const expected = claim.expected;
  if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) return null;
  const script = (expected as Record<string, unknown>)['script'];
  const flag = (expected as Record<string, unknown>)['flag'];
  if (typeof script !== 'string' || typeof flag !== 'string' || flag.trim() === '') return null;
  const subject = subjectOf(claim);
  if (subject === null) return null;
  for (const pkg of packageChainOf(subject)) {
    const scripts = facts.packageScripts.get(pkg);
    if (scripts === undefined || scripts === 'unknown') continue;
    const command = new Map(Object.entries(scripts)).get(script);
    if (command === undefined) continue;
    return scriptEntryOf(pkg, command, facts);
  }
  return null;
}

// ── setting ──────────────────────────────────────────────────────────────────

async function settingFactsOf(
  claims: readonly ClaimForFacts[],
  reads: ReadonlyMap<string, WorktreeFileRead>,
  sources: ClaimFactSources,
): Promise<Map<string, SettingFact>> {
  const settings = new Map<string, SettingFact>();
  const open: string[] = [];
  for (const claim of claims) {
    const key = claim.kind === 'setting' ? (claim.subject.symbol?.trim() ?? '') : '';
    if (key === '' || settings.has(key) || open.includes(key)) continue;
    const found = declarationIn(namedFilesOf(claim), reads, key);
    if (found === null) open.push(key);
    else settings.set(key, found);
  }
  if (open.length === 0) return settings;
  // The registry, under a cap of its own.
  const registry = sources.reader.budget(MAX_SETTINGS_REGISTRY_FILES);
  const listed = await registryListings(registry);
  for (const key of open) settings.set(key, await registrySettingFact(registry, listed, key));
  return settings;
}

// The files a setting claim names: its subject, then its places.
function namedFilesOf(claim: ClaimToCheck): string[] {
  const subject = subjectOf(claim);
  return [...(subject === null ? [] : [subject]), ...placesOf(claim)];
}

interface RegistryListing {
  readonly dir: string;
  readonly files: readonly string[];
  // The listing has every entry of the folder.
  readonly whole: boolean;
}

// Each settings registry the worktree has, with its script files.
async function registryListings(registry: SubmitReader): Promise<RegistryListing[]> {
  const listed: RegistryListing[] = [];
  for (const dir of SETTINGS_REGISTRY_DIRS) {
    const [listing] = await registry.read([dir]);
    if (listing?.entries === undefined) continue;
    const files = listing.entries
      .filter((name) => !name.endsWith('/') && REGISTRY_FILE_RE.test(name))
      .map((name) => `${dir}/${name}`);
    listed.push({ dir, files, whole: listing.total === undefined });
  }
  return listed;
}

// `key` in the registries: each one's `<group>.ts` first, then its other files. Read whole and
// declared nowhere: `{ declared: false }`; no registry, or a file the cap or a failure kept unread:
// `'unknown'`.
async function registrySettingFact(
  registry: SubmitReader,
  listed: readonly RegistryListing[],
  key: string,
): Promise<SettingFact> {
  let whole = listed.length > 0;
  for (const { dir, files, whole: listedWhole } of listed) {
    const group = `${dir}/${key.split('.')[0] ?? ''}.ts`;
    const ordered = files.includes(group) ? [group, ...files.filter((f) => f !== group)] : files;
    const found = await registryFact(registry, ordered, key);
    if (found === 'unread') whole = false;
    else if (found !== null) return found;
    if (!listedWhole) whole = false;
  }
  const searched = listed.map((one) => one.dir).join(', ');
  return whole ? { key, declared: false, searched } : 'unknown';
}

// The first named file whose text declares `key` (a default, or `'unknown'` for one that is not a
// literal); null when none of them does.
function declarationIn(
  paths: readonly string[],
  reads: ReadonlyMap<string, WorktreeFileRead>,
  key: string,
): SettingFact | null {
  for (const path of paths) {
    const content = reads.get(path)?.content;
    if (content == null) continue;
    const fact = settingDefaultIn(path, content, key);
    if (fact === 'unknown' || !('declared' in fact)) return fact;
  }
  return null;
}

// `key` in a registry's files, read in order until one declares it: its fact; null when every file
// was read and none does; `'unread'` when none does among those read and one was not read.
async function registryFact(
  registry: SubmitReader,
  files: readonly string[],
  key: string,
): Promise<SettingFact | 'unread' | null> {
  let unread = false;
  for (const file of files) {
    const [read] = await registry.read([file]);
    if (read?.content == null) {
      unread = true;
      continue;
    }
    const fact = settingDefaultIn(file, read.content, key);
    if (fact === 'unknown' || !('declared' in fact)) return fact;
  }
  return unread ? 'unread' : null;
}

// ── area ─────────────────────────────────────────────────────────────────────

async function areaFactsOf(
  claims: readonly ClaimForFacts[],
  sources: ClaimFactSources,
): Promise<Map<string, AreaFact>> {
  const paths = claims.flatMap((claim) => {
    const path = claim.kind === 'area' ? subjectOf(claim) : null;
    return path === null ? [] : [path];
  });
  const areas = new Map<string, AreaFact>();
  if (paths.length === 0) return areas;
  const index = (await sources.areaIndex?.()) ?? null;
  const mapped = index !== null && index.format !== 'none' && index.format !== 'unreadable';
  for (const path of paths) {
    if (!mapped) {
      areas.set(path, 'unknown');
      continue;
    }
    const policy = governingPolicy(index, path)?.sourceFile;
    areas.set(path, {
      areas: resolveLabels(index, path).areas,
      ...(policy !== undefined && { policy }),
    });
  }
  return areas;
}

// ── check_claims (model-step-tools 3.3) ──────────────────────────────────────

/** One draft claim's outcome, as the claim rule and the claim verifier would read it. */
export interface DraftClaimOutcome {
  id: string;
  check: ClaimCheck;
}

/**
 * The claims a draft states, checked the way the gate checks a submission's (`resolveClaimFacts`,
 * `claimOutcomeOf`) on the run's worktree: whether each holds, is refuted (a quote not at its
 * line, a symbol only mentioned, not declared), cannot be determined, or could not be read.
 * Nothing is saved; a claim that does not parse is refused by the caller's schema first.
 */
export async function checkDraftClaims(
  claims: readonly ClaimForFacts[],
  sources: ClaimFactSources,
): Promise<DraftClaimOutcome[]> {
  if (claims.length === 0) return [];
  const facts = await resolveClaimFacts(claims, sources);
  return claims.map((claim) => ({ id: claim.id, check: claimOutcomeOf(claim, facts) }));
}
