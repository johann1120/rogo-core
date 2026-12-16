// The citation reader's public surface (_plans/one-citation-reader-and-shared-helpers.md, Phase 3):
// what a locator names (`parseLocator`, `structuredLocator`), whether it is there and where
// (`lookup`, over sources an async caller first reads with `pathsToRead`), the sections a
// `#fragment` names (`sectionsOf`, `matchSection`), the excerpt a reader is shown (`excerptOf`), a
// symbol in a file (`findSymbol`), a test's title (`test-titles.ts`), and the claims a `claim:`
// locator names (`claims.ts`, verified-review-cycle 1.4: a catalogue the caller hands in as data,
// `CitationSources.claims`), and whether a claim holds (`checkClaim`, `claim-checks.ts`,
// verified-review-cycle 2.1: one pure check per kind over text and facts the caller resolved), and
// whether a claim's verdict stands (`needsVerifying`, `claim-verdicts.ts`, 3.1: the digest of every
// input its verification read). A caller imports from here,
// never from the modules behind it. Pure: no I/O, no logger, no import of governance or
// change-requests.

export type {
  AreaFact,
  ClaimCheck,
  ClaimEvidence,
  ClaimFileRead,
  ClaimInputs,
  ClaimReadFailure,
  ClaimToCheck,
  FactPlace,
  KnownFactText,
  PackageScriptsFact,
  Presence,
  SettingDefault,
  SettingFact,
  UndeterminableWhy,
} from './claim-checks.js';
export { checkClaim, settingDefaultIn, symbolPresence } from './claim-checks.js';
export type { ClaimFileContents, ClaimIdentity, ClaimNow, HeldVerdict } from './claim-verdicts.js';
export {
  CLAIM_DIGEST_HEX,
  claimDigest,
  claimInputsDigest,
  counterEvidencePaths,
  fileContentDigest,
  latestVerdictOf,
  needsVerifying,
  normalisedChallenge,
  normalisedCounterEvidence,
  normalisedReads,
  pathsToVerify,
  readsNow,
  readsOf,
} from './claim-verdicts.js';
export type { ClaimDelivery, StatedClaim } from './claims.js';
export {
  CLAIMS_SECTION,
  claimExcerpt,
  claimKey,
  claimOfProducer,
  isClaimLocator,
  upstreamClaimCatalogue,
  withOwnClaims,
} from './claims.js';
export {
  DIRECTORY_ENTRIES_SHOWN,
  EXCERPT_HEAD_LINES,
  EXCERPT_LINE_WINDOW,
  excerptOf,
  joinedExcerptOf,
} from './excerpt.js';
export { parseLocator, structuredLocator, unwrap } from './locator.js';
export type { Reference, ReferenceKind } from './references.js';
export { referencesIn } from './references.js';
export type { ScriptEntry, ScriptEntryFacts } from './script-entry.js';
export { scriptEntryOf } from './script-entry.js';
export { matchName, matchSection, sectionNamesOf, sectionsOf } from './sections.js';
export type { FileRead, LookupRequest, ReadBatchOptions } from './sources.js';
export { lookup, pathsToRead, sourceEntryOf } from './sources.js';
export type { SymbolHit, SymbolMatch } from './symbols.js';
export { findSymbol } from './symbols.js';
export type { LocatedTestDeclarations, TestDeclarations, TestTitle } from './test-titles.js';
export {
  declaredTest,
  declares,
  GENERATED_NAME_RE,
  isTestFile,
  testDeclarationsOf,
  testFilesIn,
  testTitlesOf,
} from './test-titles.js';
export type {
  CitationSources,
  ClaimCatalogue,
  ClaimLocator,
  ClaimName,
  ClaimRef,
  CommitFiles,
  DeclarationSpan,
  DocumentScope,
  Found,
  LinePlace,
  Listing,
  ListingKind,
  Locator,
  LookupNeed,
  LookupOptions,
  LookupResult,
  MatchPlace,
  Missing,
  MissingWhy,
  NameMatch,
  PathLocator,
  PathlessLocator,
  Place,
  Section,
  SectionCandidate,
  SectionMatch,
  SectionPlace,
  SourceEntry,
  StructuredCitation,
  Unchecked,
  UncheckedWhy,
  UnreadWhy,
  WrittenFile,
} from './types.js';
