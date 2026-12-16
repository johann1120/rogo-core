// The citation reader's shapes (_plans/one-citation-reader-and-shared-helpers.md, Phase 3): what a
// locator names (`locator.ts`), where the bytes come from (`CitationSources`), what a lookup
// answers (`sources.ts`), and the sections and places inside a file (`sections.ts`) an excerpt is
// cut from (`excerpt.ts`). Types only, so every module of the reader and every caller can share
// them without importing behaviour. Callers adapt to them structurally: `WrittenFile` is the
// ledger's `CitableFile`, and a `contents` map of `string | null` is accepted unchanged.

import type { DocumentEvidence } from '@rogo/api-schemas';

// ── locators ─────────────────────────────────────────────────────────────────

// What a locator names inside its file, each part optional.
interface LocatorParts {
  /** The 1-based line after `:` (or `:L`, `#L`). */
  readonly line?: number;
  /** A range's last line (`:12-20`), kept only when it is at least `line`. */
  readonly lineEnd?: number;
  /** Everything after `#`, trimmed: a heading, a heading chain (`Outer > Inner`) or a YAML id path. */
  readonly section?: string;
  /** The text after a dash separator, whitespace collapsed and one pair of wrapping quotes taken off. */
  readonly name?: string;
  /** With a `line`: the name read as a quote, leading and trailing ellipses also taken off. */
  readonly quote?: string;
}

/** A locator that names a repo path (`parseLocator`, `structuredLocator`). */
export interface PathLocator extends LocatorParts {
  /** The text it was parsed from, as given; for a structured locator, its `path[:line]` form. */
  readonly raw: string;
  /** Repo-relative, through `normalizeRepoPath`; `''` is the root. */
  readonly path: string;
  /**
   * The path has no `/` and no extension (`LICENSE`, `design`, `AcpSession`): it may be a name
   * rather than a file. A `name_test` lookup reads it as the bare test name `raw`.
   */
  readonly bare?: true;
  /** A symbol to find in the file; set only by `structuredLocator`. */
  readonly symbol?: string;
}

/** A locator with no repo path: a bare test name, a path-less `#P2.S3`, or a path outside the repo. */
export interface PathlessLocator extends LocatorParts {
  readonly raw: string;
  readonly path: null;
  /** The literal path, when one was written that is not a repo path (`/etc/x`, `C:\x`, `../x`). */
  readonly outside?: string;
}

/**
 * What a `claim:` locator names (verified-review-cycle 1.4): a claim's id, and the delivery that
 * stated it — absent for this delivery's own (`claim:k3`), the producer's activity type for an
 * upstream one (`claim:detailed_design/k3`). Both lower-cased as parsed.
 */
export interface ClaimName {
  readonly id: string;
  readonly producer?: string;
}

/**
 * A locator naming a claim a delivery states (`claim:k3`, `claim:detailed_design/k3`): no repo
 * path — `lookup` finds it in `CitationSources.claims`, never on disk. A dash's text after it is
 * its `name`, a hint, never part of the id. Tell it from the others with `isClaimLocator`.
 */
export interface ClaimLocator extends PathlessLocator {
  readonly claim: ClaimName;
}

/** What a citation names: `parseLocator`'s result. Discriminated on `path`, then `claim`. */
export type Locator = PathLocator | PathlessLocator | ClaimLocator;

/** The input of `structuredLocator`: a citation a payload states as fields, not text. */
export interface StructuredCitation {
  readonly path: string;
  readonly line?: number;
  readonly symbol?: string;
}

// ── sources ──────────────────────────────────────────────────────────────────

/**
 * One file the submission writes — structurally the ledger's `CitableFile`, so a `CitableFile[]`
 * is accepted as it is. `content`: the bytes the accepted submit writes there. `sections`: the
 * names its renderer declares, read only when `content` is absent (the plan's ids when its render
 * failed, 4.4).
 */
export interface WrittenFile {
  readonly path: string;
  readonly content?: string;
  readonly sections?: readonly string[];
}

/** Why bytes that were asked for are not held: `absent` is the doer's, every other reason is not. */
export type UnreadWhy = 'absent' | 'oversized' | 'outside_worktree' | 'unreadable' | 'cap';

/**
 * What a read of one path gave. In `CitationSources.contents` a plain `string` is a file and `null`
 * is `{ kind: 'unread', why: 'unreadable' }`, so today's `ReadonlyMap<string, string | null>` is a
 * valid `contents`.
 */
export type SourceEntry =
  | { readonly kind: 'file'; readonly content: string }
  | {
      readonly kind: 'directory';
      /** Its entries' names, sorted, a subdirectory's ending in `/`; capped by the reader. */
      readonly entries: readonly string[];
      /** How many entries it has in all, when `entries` is capped; absent, `entries` is all. */
      readonly total?: number;
    }
  | { readonly kind: 'unread'; readonly why: UnreadWhy };

/** What a listing says a path is. */
export type ListingKind = 'file' | 'directory' | 'symlink' | 'other';

/**
 * The worktree's typed listing (3.7): every path walked, with its kind. A path under one of
 * `unwalked` (a skipped directory such as `node_modules`) is not known either way.
 */
export interface Listing {
  readonly entries: ReadonlyMap<string, ListingKind>;
  readonly unwalked: ReadonlySet<string>;
}

/**
 * What a bare test name is searched under: a document's `paths`, less its `excludePaths` — literal
 * directory prefixes, as everywhere else a document is scoped.
 */
export interface DocumentScope {
  paths: readonly string[];
  excludePaths?: readonly string[];
}

/** The files of one commit, for a reader of a past run (run-analysis). */
export interface CommitFiles {
  readonly commit: string;
  /** Every file path at the commit; null when the commit is not in the clone. */
  readonly files: ReadonlySet<string> | null;
}

/**
 * Everything a lookup may read, already in memory: `lookup` is synchronous over it, and
 * `pathsToRead` says what an async caller must read into `contents` first.
 */
export interface CitationSources {
  /** The files the submission writes, with their content where known. */
  readonly written?: readonly WrittenFile[];
  /** Bytes already read, by repo path. */
  readonly contents?: ReadonlyMap<string, SourceEntry | string | null>;
  /** The worktree's typed listing; null: it could not be taken; absent: not taken. */
  readonly listing?: Listing | null;
  /** Paths the submission removes. */
  readonly removed?: ReadonlySet<string>;
  /**
   * The work's files as the run left it, for a bare test name; null: the listing could not be
   * taken; absent: the listing's files are used.
   */
  readonly workFiles?: ReadonlySet<string> | null;
  /** A commit's files, read alone in place of the worktree's sources. */
  readonly atCommit?: CommitFiles;
  /**
   * The claims a `claim:` locator may name, by citation key (`claimKey`: `k3` for the delivery's
   * own, `detailed_design/k3` for an upstream one) — `claimCatalogueOf`. Absent: not known, and a
   * claim locator is not checked; empty: none is stated, and one is the doer's miss.
   */
  readonly claims?: ClaimCatalogue;
}

// ── claims (verified-review-cycle 1.4) ───────────────────────────────────────

/**
 * One claim a delivery states, as a citation of it resolves: what it says and is about, which
 * delivery stated it, and the place it renders in — the delivery's document with the claims
 * section (`CLAIMS_SECTION`), one row per claim. A consumer needing the claim's text (an excerpt)
 * or its file (a carry digest, a work citation) reads it here.
 */
export interface ClaimRef {
  readonly id: string;
  /** The activity type of the delivery that stated it. */
  readonly producer: string;
  /** Stated by the delivery under judgement (cited bare), not an upstream one. */
  readonly own: boolean;
  readonly kind: string;
  readonly statement: string;
  readonly subject: { readonly path: string; readonly symbol?: string };
  /** The repo `path:line` places the claim says show it. */
  readonly locators: readonly string[];
  /**
   * The document it renders in and the section there; `path` is `''` when the delivery renders
   * no document that could be named.
   */
  readonly rendered: { readonly path: string; readonly section: string };
  /**
   * Whether the claim may stand as a `must`'s evidence (verified-review-cycle 3.3), as data from
   * whoever built the catalogue — never decided here:
   *   settled   the deterministic checks decided it (it holds, or it is refuted)
   *   admitted  its kind is one the reading verifier is admitted for
   * Neither: the doer's assumption, not a truth claim — the conformance rule refuses it as a
   * `must`'s evidence. Absent: not known, and not checked.
   */
  readonly settled?: boolean;
  readonly admitted?: boolean;
  /**
   * Its verdict where the catalogue's builder knows one (verified-review-cycle 4.2), as data:
   * for a delivery's own claims, the deterministic checks' outcome on the facts its submit read
   * (`holds` or `refuted`; a claim left to the reading verifier has none yet); for an upstream
   * one, the latest entry of its delivery's verdict record. Absent: not known. A table answer's
   * claim cell rests only on a claim whose known verdict is `holds`.
   */
  readonly verdict?: 'holds' | 'refuted' | 'undeterminable';
}

/** The claims a lookup may resolve, by citation key (`claimKey`). */
export type ClaimCatalogue = ReadonlyMap<string, ClaimRef>;

// ── lookup ───────────────────────────────────────────────────────────────────

/**
 * What a lookup must establish: `path`, that the path exists; `place`, also that the place the
 * locator names inside it is there; `excerpt`, also that the bytes to cut an excerpt from are held.
 */
export type LookupNeed = 'path' | 'place' | 'excerpt';

export interface LookupOptions {
  readonly need: LookupNeed;
  /** The answer's evidence kind: `name_test` reads a bare path as a test name and requires its name. */
  readonly evidenceKind?: DocumentEvidence;
  /** The answering document's scope, where a bare test name is searched. */
  readonly scope?: DocumentScope;
  /** The work's code exists (the developer, a code review): a missing test is the doer's miss. */
  readonly codeExists?: boolean;
}

/** A markdown heading or a YAML id path, with the lines it spans. */
export interface Section {
  /** The heading's text (`Side effects`) or the id path (`P1.S5`). */
  readonly name: string;
  /** Markdown: the enclosing level 2–6 headings and this one, joined by ` > `. YAML: `name`. */
  readonly qualified: string;
  /** Markdown: the number of `#` (2 to 6). YAML: the number of ids in the path. */
  readonly level: number;
  /** 1-based, the heading's own line (YAML: the mapping's first line). */
  readonly startLine: number;
  /** 1-based and inclusive. */
  readonly endLine: number;
}

/** `matchSection`'s answer: one section, none (with every section's `qualified`), or several. */
export type SectionMatch =
  | { readonly section: Section }
  | { readonly missing: readonly string[] }
  | { readonly ambiguous: readonly Section[] };

/** `matchName`'s answer: one name, none (with every name), or several. */
export type NameMatch =
  | { readonly name: string }
  | { readonly missing: readonly string[] }
  | { readonly ambiguous: readonly string[] };

/** A declaration's span: its 1-based lines (its leading comment included) and what it is called. */
export interface DeclarationSpan {
  readonly startLine: number;
  readonly endLine: number;
  /** How a header names it: `function retry`, `method close`, `it("stops")`. */
  readonly label: string;
}

/** A `#section`: the section found. */
export interface SectionPlace {
  readonly how: 'section';
  readonly section: Section;
}

/** A `:line` or `:line-end`: the lines cited, `lineEnd` clamped to the file's last line. */
export interface LinePlace {
  readonly how: 'line';
  readonly line: number;
  /** At least `line`; `line` itself for a single line. */
  readonly lineEnd: number;
}

/** A test title, a symbol or a name, found in the file. */
export interface MatchPlace {
  readonly how: 'test' | 'symbol' | 'name';
  /** The line the match is on; a declaration's own `startLine` when the match is the declaration. */
  readonly line: number;
  /** The declaration that holds the match; absent, `line` is read as a cited line. */
  readonly declaration?: DeclarationSpan;
}

/** Where inside the file a lookup found the locator's place; what `excerptOf` cuts. */
export type Place = SectionPlace | LinePlace | MatchPlace;

/** The locator names something there. */
export interface Found {
  readonly found: true;
  /** `claim`: a `claim:` locator, found in `CitationSources.claims` (`claim` holds it). */
  readonly kind: 'file' | 'directory' | 'claim';
  /**
   * The repo path it resolved to; for a path-less test name, the test file it was found in; for a
   * claim, the document it renders in (`ClaimRef.rendered.path`, `''` when none could be named).
   */
  readonly path: string;
  /** The source that answered. */
  readonly via: 'written' | 'contents' | 'listing' | 'commit' | 'claims';
  /** The claim a `claim:` locator names, when `kind` is `claim`. */
  readonly claim?: ClaimRef;
  /** The file's bytes, when the sources hold them. */
  readonly content?: string;
  /** A directory's entries, when known (from `contents`, or the listing's children). */
  readonly entries?: readonly string[];
  /** How many entries the directory has, when `entries` is capped. */
  readonly total?: number;
  /** The place inside, when the locator names one and `need` is not `path`. */
  readonly place?: Place;
}

/** A section a cited heading could be, when more than one has its slug. */
export interface SectionCandidate {
  readonly name: string;
  readonly line: number;
}

interface MissingBase {
  readonly found: false;
}

/** The doer's miss: the locator names something that is not there. */
export type Missing =
  | (MissingBase & {
      readonly why: 'no_file';
      readonly path: string | null;
      /** The literal path, when the locator wrote one outside the repo. */
      readonly outside?: string;
    })
  | (MissingBase & {
      readonly why: 'no_section';
      readonly path: string;
      readonly section: string;
      /** No section matched: the file's sections, by `qualified` (`[]` for a directory). */
      readonly sections?: readonly string[];
      /** Several matched: each, with its line, so the doer can cite one as `path:line`. */
      readonly ambiguous?: readonly SectionCandidate[];
    })
  | (MissingBase & {
      readonly why: 'line_past_end';
      readonly path: string;
      readonly line: number;
      readonly lineCount: number;
    })
  | (MissingBase & {
      readonly why: 'name_not_found';
      readonly path: string | null;
      /** A test name that is declared nowhere searched. */
      readonly name?: string;
      /** A structured symbol the file does not hold. */
      readonly symbol?: string;
      /** The test files searched, all of them. */
      readonly searched?: readonly string[];
      /** The titles those files declare, all of them. */
      readonly titles?: readonly string[];
    })
  | (MissingBase & {
      /** A `claim:` locator naming no claim the catalogue holds (verified-review-cycle 1.4). */
      readonly why: 'no_claim';
      readonly path: null;
      /** The citation key as cited (`k9`, `detailed_design/k9`). */
      readonly claim: string;
      /** Every key the catalogue holds, sorted — what the doer may cite instead. */
      readonly known: readonly string[];
    });

/** Every reason a lookup is the doer's miss. */
export type MissingWhy = Missing['why'];

/**
 * Why a lookup could not tell — never the doer's: the bytes are not held (`not_read`, a read that
 * failed or was refused, a read cap), there is no listing, no claim catalogue (`no_claims`), or a
 * test cannot be told there yet —
 * or at all: `no_title_reader` is a test file in a language whose titles Rogo does not read
 * (`hasTitleReader`: Python, Go, Ruby; one-citation-reader-and-shared-helpers 7.1).
 */
export type UncheckedWhy =
  | Exclude<UnreadWhy, 'absent'>
  | 'no_snapshot'
  | 'not_read'
  | 'title_generated'
  | 'no_title_reader'
  | 'no_test_files'
  | 'test_not_written'
  // A `claim:` locator where no claim catalogue was handed in (`CitationSources.claims` absent).
  | 'no_claims';

/** Not checked: neither found nor the doer's miss. */
export interface Unchecked {
  readonly found: null;
  readonly why: UncheckedWhy;
  readonly path: string | null;
}

/** `lookup`'s answer: `found` is true, false (the doer's) or null (not checked). */
export type LookupResult = Found | Missing | Unchecked;
