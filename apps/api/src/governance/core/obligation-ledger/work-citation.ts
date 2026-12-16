// A work-answered obligation cites the work (in-session-doer-validation 2.2). A document marked
// `answeredInWork: true` asks the design or the plan to SAY its answer — "the design answers each
// item" — so an existing code line cannot be that answer: CR-5's architect cited
// `usdMetered: false` for `check.harness-change#9` and the gate let it through. Such an
// obligation (`Obligation.answeredInWork`, set only on a designer's or a planner's list —
// `profileForActivity`) is answered `holds` by citing a file the submit itself writes
// (`citablePaths`, which the conformance rule sees as `written`), and, where that file is a
// rendered document with sections, one of its sections — `<CR docs dir>/design/design.md#Side
// effects`, a plan step `#P2.S3` of the plan file — or a line of it the file has (`design.md:40`,
// D20 of one-citation-reader-and-shared-helpers). A quote cites its line. Whether the section
// named is one the file renders is `citation_section_missing`'s check, not this one. The locator
// is read, and the written file found, by the citation reader (`parseLocator`, `lookup`), as the
// conformance rule and the judge read it.
//
// Pure and synchronous. A submit that renders no citable work — no CR docs dir known, a render
// that threw (`solution-design/contract.ts` `designCitablePaths`) — leaves these answers NOT
// CHECKED, said out loud and never a refusal. An evidence kind that names no path (`name_test`,
// `none`) is not checked here either; a `quote_line` that does not parse is its own finding.
//
// A claim (verified-review-cycle 1.4) answers in the work when it is this delivery's own
// (`claim:k3`, `ClaimRef.own`): its row renders in the work the submit writes — the document
// holding its claims section (`ClaimRef.rendered`, `design/detailed-design.md#Current behaviour`).
// An upstream delivery's claim (`claim:detailed_design/k3`) is what exists, stated by someone else:
// it does not say this submission's answer, so it does not cite the work. One the catalogue does
// not hold is not the work either (and is the citation check's finding too). With no catalogue
// handed in, a claim citation is not checked here.

import type { Obligation } from '@rogo/api-schemas';
import { normalizeRepoPath, truncate } from '@rogo/api-schemas/primitives';

import type {
  ClaimCatalogue,
  Listing,
  Locator,
} from '../../../shared/core/domain/citation/index.js';
import {
  isClaimLocator,
  lookup,
  parseLocator,
  sectionNamesOf,
} from '../../../shared/core/domain/citation/index.js';
import type { CitableFile } from './citable.js';
import { quotedLocatorOf } from './evidence-checks.js';

// One `holds` answer that cites, with the obligation it answers.
export interface CitedAnswer {
  obligation: Obligation;
  locator: string;
}

export interface WorkCitationFinding {
  rule: 'obligation_not_cited_in_work';
  // Each work-answered obligation whose locator cites something other than the work; `claim`
  // when that locator names a claim (verified-review-cycle 1.4).
  items: {
    id: string;
    level: Obligation['level'];
    text: string;
    locator: string;
    claim?: true;
  }[];
  // What the submit writes, each file with the sections it renders — what the doer may cite.
  work: { path: string; sections: string[] }[];
}

/**
 * The finding on the work-answered answers that do not cite the work; null when none. `claims`:
 * the claim catalogue a `claim:` locator is looked up in (absent: a claim citation is not checked).
 */
export function workCitationFinding(
  answers: readonly CitedAnswer[],
  written: readonly CitableFile[] | undefined,
  warn?: (message: string) => void,
  claims?: ClaimCatalogue,
): WorkCitationFinding | null {
  const owed = answers.filter(({ obligation }) => obligation.answeredInWork === true);
  if (owed.length === 0) return null;
  const work = written ?? [];
  if (work.length === 0) {
    const ids = owed.map(({ obligation }) => obligation.id).join(', ');
    warn?.(
      `documents: ${ids} answered in the work not checked — this submit renders no citable work`,
    );
    return null;
  }
  const items = owed
    .filter(({ obligation, locator }) => !citesWork(obligation, locator, work, claims))
    .map(({ obligation, locator }) => ({
      id: obligation.id,
      level: obligation.level,
      text: obligation.text,
      locator,
      ...(obligation.evidence === 'cite_file' &&
        isClaimLocator(parseLocator(locator)) && { claim: true as const }),
    }));
  if (items.length === 0) return null;
  return {
    rule: 'obligation_not_cited_in_work',
    items,
    work: work.map((file) => ({ path: file.path, sections: [...sectionNamesOf(file)] })),
  };
}

// Whether the locator names a file the submit writes — by a section or a line it has, where it is
// a rendered document with sections; cited whole, where it has none; a quote names its line. True
// for a locator naming no path to check here. A claim: this delivery's own (see the header).
function citesWork(
  obligation: Obligation,
  locator: string,
  work: readonly CitableFile[],
  claims: ClaimCatalogue | undefined,
): boolean {
  const cited = citedLocation(obligation.evidence, locator);
  if (cited === null) return true;
  if (isClaimLocator(cited)) return claimInWork(cited, claims);
  // Only the work is looked in: a path it does not write is not there.
  const found = lookup(
    cited,
    { written: work, listing: NO_LISTING },
    {
      need: 'place',
      evidenceKind: obligation.evidence,
    },
  );
  if (cited.path === null || (found.found === false && found.why === 'no_file')) return false;
  if (obligation.evidence !== 'cite_file' || cited.section !== undefined) return true;
  // A line the file has (D20); one its bytes cannot tell is not refused here.
  if (cited.line !== undefined) return found.found !== false;
  const path = cited.path;
  const file = work.find((entry) => normalizeRepoPath(entry.path) === path);
  return file === undefined || sectionNamesOf(file).length === 0;
}

// A claim cites the work when the catalogue holds it as this delivery's own; with no catalogue it
// is not checked here.
function claimInWork(cited: Locator, claims: ClaimCatalogue | undefined): boolean {
  if (claims === undefined) return true;
  const found = lookup(cited, { claims }, { need: 'path' });
  return found.found === true && found.claim?.own === true;
}

// Nothing listed: a written file is the only thing a work citation can name.
const NO_LISTING: Listing = { entries: new Map(), unwalked: new Set() };

// What a work citation of this evidence kind names: a `cite_file`'s locator, a `quote_line`'s when
// it is one. Null for a kind naming no path here, and for a quote that does not parse (its own
// finding).
function citedLocation(evidence: Obligation['evidence'], locator: string): Locator | null {
  switch (evidence) {
    case 'cite_file': {
      return parseLocator(locator);
    }
    case 'quote_line': {
      return quotedLocatorOf(locator);
    }
    case 'name_test':
    case 'none': {
      return null;
    }
  }
}

// The most of an obligation's text the finding re-emits.
const TEXT_MAX_CHARS = 200;

/** The corrective deny — which obligations, what they cited, and the work they may cite. */
export function renderWorkCitationFinding(finding: WorkCitationFinding): string {
  const lines = finding.items
    .map((item) => {
      const text = truncate(item.text, TEXT_MAX_CHARS);
      return `  - ${item.id} [${item.level}] ${text}\n    cites "${item.locator}"`;
    })
    .join('\n');
  const work = finding.work
    .map((file) =>
      file.sections.length === 0
        ? `  - ${file.path}`
        : `  - ${file.path} — sections: ${file.sections.join(', ')}`,
    )
    .join('\n');
  // Named only where a claim was cited, so a denial without one reads as it always did.
  const claims = finding.items.some((item) => item.claim === true)
    ? ' A claim answers here only when this submission states it — `claim:<id>` of your own `claims`; a claim an upstream delivery stated (`claim:<producer>/<id>`) is not your work.'
    : '';
  return `These obligations are answered in your work — what this submit writes, not code that already exists — but their locators cite something else:\n${lines}\nCite where your submission answers each one, as \`path#Heading\` of a section it renders (a quote as \`path:line — text\` of that file).${claims} What this submit writes:\n${work}\nWhere the answer is not written yet, write it into the section first, then re-submit.`;
}
