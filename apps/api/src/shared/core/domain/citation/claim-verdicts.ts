// When a claim's verdict stands, and when it must be verified again (verified-review-cycle 3.1).
//
// A verdict (`ClaimVerdict`, `@rogo/api-schemas` `claim-verdicts.ts`) carries the digest of every
// input its verification read: the claim itself (`claimDigest`: its kind, statement, subject and
// expected — not its id, not the `locators` it points at, not its counter-evidence), and the
// content of EVERY file the verification read (`reads`: the subject, the files the verifier traced,
// the configuration it read, the counter-evidence's files), and the counter-evidence locators
// themselves. `needsVerifying` is true only when that digest changed:
//
//   - the claim changed (a new `claimDigest`), or there is no verdict yet;
//   - any file the verification read changed, appeared or went away — a file it read and the
//     claim never cited included, because a callee can change while the citations stay the same;
//   - counter-evidence was given, changed or withdrawn (3.4) — a challenge is a new input, and its
//     locators join the digest, so it re-opens the verdict through this same rule;
//   - a reviewer's challenge was filed, or names other places (3.5). Once a verdict was decided on
//     a challenge, the challenge stays one of its inputs: a later look that names none (the doer's
//     revise) reads it as still there, so the doer cannot withdraw a reviewer's evidence.
//
// Nothing else re-opens it: a reply, an argument, a reworded narrative are no input. A file the
// caller could not say the content of now (absent from `contents`) is not known to be unchanged,
// so the claim is verified again — fail closed.
//
// Pure, like the rest of the citation reader: what a file holds now comes in as data.

import type { ClaimChallengeInput, ClaimInputRead, ClaimVerdict } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { canonicalJson, shortDigest } from '../content-digest.js';
import { parseLocator } from './locator.js';

// Hex characters of every digest here.
export const CLAIM_DIGEST_HEX = 32;

/** The part of a claim that is the claim: what it asserts, about what. */
export interface ClaimIdentity {
  readonly kind: string;
  readonly statement?: string | undefined;
  readonly subject: { readonly path: string; readonly symbol?: string | undefined };
  readonly expected: unknown;
}

/** What a file holds now, by repo path: its text, or null — nothing there, or not readable. */
export type ClaimFileContents = ReadonlyMap<string, string | null>;

/** The digest of the claim alone. */
export function claimDigest(claim: ClaimIdentity): string {
  return shortDigest(
    canonicalJson({
      kind: claim.kind,
      statement: claim.statement ?? null,
      subject: { path: claim.subject.path, symbol: claim.subject.symbol ?? null },
      expected: claim.expected ?? null,
    }),
    CLAIM_DIGEST_HEX,
  );
}

/** The digest of one file's content; null for nothing there or nothing read. */
export function fileContentDigest(content: string | null): string | null {
  return content === null ? null : shortDigest(content, CLAIM_DIGEST_HEX);
}

/** Each read once, by its repo path, in path order — what a digest is taken over. */
export function normalisedReads(reads: readonly ClaimInputRead[]): ClaimInputRead[] {
  const byPath = new Map<string, ClaimInputRead>();
  for (const read of reads) {
    const path = repoPathOf(read.path);
    if (!byPath.has(path)) byPath.set(path, { path, digest: read.digest });
  }
  return [...byPath.values()].toSorted((a, b) => byCodeUnit(a.path, b.path));
}

/** Counter-evidence locators as a digest takes them: trimmed, each once, in order. */
export function normalisedCounterEvidence(locators: readonly string[] | undefined): string[] {
  return [...new Set((locators ?? []).map((locator) => locator.trim()).filter((l) => l !== ''))];
}

/**
 * The digest of every input a verification read: the claim, each file's digest, the locators —
 * the counter-evidence's, and a reviewer's challenge's (3.5) when there is one. No challenge: the
 * digest every verdict decided before challenges was taken with.
 */
export function claimInputsDigest(input: {
  readonly claim: ClaimIdentity;
  readonly reads: readonly ClaimInputRead[];
  readonly counterEvidence?: readonly string[] | undefined;
  readonly challenge?: ClaimChallengeInput | undefined;
}): string {
  const challenge = normalisedChallenge(input.challenge);
  return shortDigest(
    canonicalJson({
      claim: claimDigest(input.claim),
      reads: normalisedReads(input.reads),
      counterEvidence: normalisedCounterEvidence(input.counterEvidence),
      ...(challenge !== undefined && { challenge }),
    }),
    CLAIM_DIGEST_HEX,
  );
}

/** A challenge as a digest takes it: its locators trimmed, each once, in order; none: undefined. */
export function normalisedChallenge(
  challenge: ClaimChallengeInput | undefined,
): ClaimChallengeInput | undefined {
  if (challenge === undefined) return undefined;
  const locators = normalisedCounterEvidence(challenge.locators);
  return locators.length === 0 ? undefined : { by: challenge.by, locators };
}

/** What a standing verdict is compared on. */
export type HeldVerdict = Pick<
  ClaimVerdict,
  'claimDigest' | 'inputsDigest' | 'reads' | 'counterEvidence' | 'challenge'
>;

/**
 * What the claim is now: the claim, its counter-evidence, a reviewer's challenge of it, and what
 * each file holds now. `challenge` absent: the held verdict's own, if it was decided on one.
 */
export interface ClaimNow {
  readonly claim: ClaimIdentity;
  readonly counterEvidence?: readonly string[] | undefined;
  readonly challenge?: ClaimChallengeInput | undefined;
  readonly contents: ClaimFileContents;
}

/**
 * The files a verification of the claim must read now, by repo path: those its standing verdict
 * read, the subject and the files its counter-evidence names — what the caller reads before it
 * asks `needsVerifying`, and what a fresh verification starts from.
 */
export function pathsToVerify(
  held: Pick<HeldVerdict, 'reads'> | undefined,
  claim: ClaimIdentity,
  counterEvidence?: readonly string[],
): string[] {
  const paths = [
    repoPathOf(claim.subject.path),
    ...(held?.reads ?? []).map((read) => repoPathOf(read.path)),
    ...counterEvidencePaths(counterEvidence),
  ];
  return [...new Set(paths.filter((path) => path !== ''))];
}

/** The repo paths a set of counter-evidence locators name, each once. */
export function counterEvidencePaths(locators: readonly string[] | undefined): string[] {
  return [
    ...new Set(
      normalisedCounterEvidence(locators).flatMap((locator) => {
        const path = parseLocator(locator).path;
        return path === null || path === '' ? [] : [path];
      }),
    ),
  ];
}

/**
 * Whether the claim must be verified (again): true when it has no verdict, or when the digest of
 * its inputs now differs from the one its verdict was decided on. A file the verdict read that
 * `contents` does not say the content of now counts as changed.
 */
export function needsVerifying(held: HeldVerdict | undefined, now: ClaimNow): boolean {
  if (held === undefined) return true;
  if (held.claimDigest !== claimDigest(now.claim)) return true;
  const reads = readsNow(held.reads, now.contents);
  if (reads === null) return true;
  const counter = normalisedCounterEvidence(now.counterEvidence);
  const challenge = normalisedChallenge(now.challenge ?? held.challenge);
  // A counter-evidence or challenge file not read yet is new input.
  const read = new Set(reads.map((one) => one.path));
  const given = [...counter, ...(challenge?.locators ?? [])];
  if (counterEvidencePaths(given).some((path) => !read.has(path))) return true;
  return (
    claimInputsDigest({ claim: now.claim, reads, counterEvidence: counter, challenge }) !==
    held.inputsDigest
  );
}

/** The reads of a verdict as they would be taken now; null when one path's content is not known. */
export function readsNow(
  reads: readonly ClaimInputRead[],
  contents: ClaimFileContents,
): ClaimInputRead[] | null {
  const now: ClaimInputRead[] = [];
  for (const read of normalisedReads(reads)) {
    if (!contents.has(read.path)) return null;
    now.push({ path: read.path, digest: fileContentDigest(contents.get(read.path) ?? null) });
  }
  return now;
}

/** The reads a verification took, from what it read: each path with its content's digest. */
export function readsOf(paths: readonly string[], contents: ClaimFileContents): ClaimInputRead[] {
  return normalisedReads(
    paths.map((path) => ({
      path: repoPathOf(path),
      digest: fileContentDigest(contents.get(repoPathOf(path)) ?? null),
    })),
  );
}

/** The latest verdict on one claim id, in record order; undefined when there is none. */
export function latestVerdictOf<T extends Pick<ClaimVerdict, 'claimId'>>(
  verdicts: readonly T[],
  claimId: string,
): T | undefined {
  return verdicts.findLast((verdict) => verdict.claimId === claimId);
}

function repoPathOf(path: string): string {
  return normalizeRepoPath(path) ?? path.trim();
}

function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
