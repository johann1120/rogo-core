// What a `claim:` locator names (verified-review-cycle 1.4): a claim a delivery states about what
// exists, cited by id — `claim:k3` for the delivery's own, `claim:detailed_design/k3` for one an
// upstream delivery stated (its producer's activity type, then the id). A claim id is unique within
// its delivery (the wire schema refines it), so the pair names one claim.
//
// The claims are not on disk: the caller hands them in as data — `CitationSources.claims`, a
// catalogue by citation key built here from each delivery's claims and the documents it renders —
// and `lookup` finds a claim locator there alone. Each claim carries the place it renders in (the
// delivery's document holding the claims section, `CLAIMS_SECTION`, one row per claim), so a
// consumer that needs a file for it — a work citation, a carry digest — has one. Pure: no I/O, no
// import of governance or change-requests.

import { truncate } from '@rogo/api-schemas/primitives';

import { matchName, matchSection, sectionsOf } from './sections.js';
import type {
  ClaimCatalogue,
  ClaimLocator,
  ClaimName,
  ClaimRef,
  Locator,
  WrittenFile,
} from './types.js';

/** The section a delivery renders its claims under, one row per claim. */
export const CLAIMS_SECTION = 'Current behaviour';

/** One claim as a delivery states it — structurally the wire `Claim`, of which only these are read. */
export interface StatedClaim {
  readonly id: string;
  readonly kind: string;
  readonly statement: string;
  readonly subject: { readonly path: string; readonly symbol?: string | undefined };
  readonly locators?: readonly string[] | undefined;
  /** What the catalogue says of it as evidence (`ClaimRef.settled` / `admitted`); absent: not known. */
  readonly settled?: boolean | undefined;
  readonly admitted?: boolean | undefined;
  /** Its verdict where known (`ClaimRef.verdict`); absent: not known. */
  readonly verdict?: 'holds' | 'refuted' | 'undeterminable' | undefined;
}

/** A delivery's claims, with the producer that stated them and the documents it renders. */
export interface ClaimDelivery {
  /** The activity type of the delivery. */
  readonly producer: string;
  readonly claims: readonly StatedClaim[];
  /**
   * The documents it renders, each with its content (or its declared `sections`) where known — the
   * one holding `CLAIMS_SECTION` is where its claims render.
   */
  readonly documents: readonly WrittenFile[];
}

/** Whether a locator names a claim (`claim:k3`). */
export function isClaimLocator(locator: Locator): locator is ClaimLocator {
  return 'claim' in locator;
}

/** The key a claim is cited and catalogued by: `k3`, or `<producer>/k3` for an upstream one. */
export function claimKey(name: ClaimName): string {
  return name.producer === undefined ? name.id : `${name.producer}/${name.id}`;
}

/**
 * A claim locator read as `producer`'s: a bare `claim:k3` gets `producer`, as a reviewer reads the
 * claims a producer's answers cite (its own claims, cited bare). Anything else, as given.
 */
export function claimOfProducer(locator: Locator, producer: string): Locator {
  if (!isClaimLocator(locator) || locator.claim.producer !== undefined) return locator;
  return { ...locator, claim: { ...locator.claim, producer } };
}

/**
 * The catalogue of upstream deliveries' claims, each keyed `<producer>/<id>` — what a downstream
 * doer, or a reviewer of a producer, cites them by. A producer listed twice: its first delivery.
 */
export function upstreamClaimCatalogue(deliveries: readonly ClaimDelivery[]): ClaimCatalogue {
  const catalogue = new Map<string, ClaimRef>();
  for (const delivery of deliveries) {
    for (const ref of refsOf(delivery, false)) {
      const key = claimKey(ref);
      if (!catalogue.has(key)) catalogue.set(key, ref);
    }
  }
  return catalogue;
}

/**
 * The catalogue a delivery's own citations resolve against: its own claims, keyed bare (`k3`) and
 * by its producer (`detailed_design/k3`), and `upstream`'s claims of every other producer — never
 * an earlier delivery of its own producer, whose claims this one replaces. `own` null: upstream's
 * alone (its own claims, if any, dropped).
 */
export function withOwnClaims(
  upstream: ClaimCatalogue | undefined,
  own: ClaimDelivery | null,
): ClaimCatalogue {
  const catalogue = new Map<string, ClaimRef>();
  for (const [key, ref] of upstream ?? new Map<string, ClaimRef>()) {
    if (ref.own || ref.producer === own?.producer) continue;
    catalogue.set(key, ref);
  }
  if (own === null) return catalogue;
  for (const ref of refsOf(own, true)) {
    catalogue.set(ref.id, ref);
    // A producer not known (`''`): its claims are cited bare alone.
    if (ref.producer !== '') catalogue.set(claimKey(ref), ref);
  }
  return catalogue;
}

/**
 * What a reader is shown of a claim, within `max` characters: its id, kind and producer, the place
 * it renders in, its statement, its subject and the places it says show it.
 */
export function claimExcerpt(ref: ClaimRef, max: number): string {
  const where = ref.rendered.path === '' ? '' : ` — ${ref.rendered.path}#${ref.rendered.section}`;
  const subject =
    ref.subject.symbol === undefined
      ? ref.subject.path
      : `${ref.subject.path} (${ref.subject.symbol})`;
  const lines = [
    `claim ${ref.id} (${ref.kind}), stated by ${ref.producer}${where}`,
    ref.statement,
    `subject: ${subject}`,
    ...(ref.locators.length === 0 ? [] : [`shown at: ${ref.locators.join(', ')}`]),
  ];
  return truncate(lines.join('\n'), max);
}

// Each claim of a delivery as a catalogue holds it, its ids lower-cased as a locator's are.
function refsOf(delivery: ClaimDelivery, own: boolean): ClaimRef[] {
  const rendered = { path: renderedPathOf(delivery.documents), section: CLAIMS_SECTION };
  return delivery.claims.map((claim) => ({
    id: claim.id.toLowerCase(),
    producer: delivery.producer,
    own,
    kind: claim.kind,
    statement: claim.statement,
    subject: {
      path: claim.subject.path,
      ...(claim.subject.symbol !== undefined && { symbol: claim.subject.symbol }),
    },
    locators: [...(claim.locators ?? [])],
    rendered,
    ...(claim.settled !== undefined && { settled: claim.settled }),
    ...(claim.admitted !== undefined && { admitted: claim.admitted }),
    ...(claim.verdict !== undefined && { verdict: claim.verdict }),
  }));
}

// The document a delivery's claims render in: the first holding `CLAIMS_SECTION` (read off its
// content, or its declared sections where it has none); else its first document; else none (`''`).
function renderedPathOf(documents: readonly WrittenFile[]): string {
  const holding = documents.find((document) => holdsClaimsSection(document));
  return holding?.path ?? documents[0]?.path ?? '';
}

function holdsClaimsSection(document: WrittenFile): boolean {
  if (document.content !== undefined) {
    return !(
      'missing' in matchSection(CLAIMS_SECTION, sectionsOf(document.path, document.content))
    );
  }
  return !('missing' in matchName(CLAIMS_SECTION, document.sections ?? []));
}
