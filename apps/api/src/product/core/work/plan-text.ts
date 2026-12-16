// The Rogo sections of a plan's text and the plan's digest (_plans/plans-in-rogo-work-units.md, 2.1
// and 2.5): which lines `parsePlanGrid` reads — the `Rogo:` header, the `## Rogo grid` section and
// every independent `## Product area A<n>` and `## Work item W<n>` section — and their canonical text, whose
// sha256 is the digest a check, its stamp and a filing are bound to.
//
// The canonical text is the one normalisation the plan-management skill's `validate-plan.sh`
// repeats to compare a stamp with the plan as it is now; both are tested against the fixtures under
// `apps/api/test/fixtures/plan-grid/`. Changing it changes every digest: bump
// `PLAN_DIGEST_VERSION` and the script together.
//
// - Kept: the header line, then each Rogo section in the order it appears, from its heading to the
//   next `#` or `##` heading.
// - Left out: the `Grid check:` stamp line, and the plan-management stamps (a blockquote starting
//   `> **Run rules:**` or `> **SOLID requirements:**`): stamps are about the plan, not in it.
// - Each line loses its trailing whitespace; a table row is re-written `| a | b |` with each cell
//   trimmed and a separator cell as `---`, so re-padding a table changes nothing.
// - Runs of blank lines become one; none at the start or the end.

import { type Heading, headings, splitLines } from '@rogo/api-schemas/primitives';

import { sha256 } from '../../../shared/core/domain/content-digest.js';

export const PLAN_DIGEST_VERSION = 'rogo-plan/2';

const BOM = '﻿';
const GRID_HEADING = 'rogo grid';
// Area and work-item sections are siblings, rather than ownership containers.
const AREA_HEADING = /^Product area\s+(A[1-9]\d{0,2})\b/i;
const ITEM_HEADING = /^Work item\s+(W[1-9]\d{0,2})\b/i;
const FORMAT_LINE = /^Rogo format:(.*)$/i;
export const NEW_MARK = '★';
const HEADER_LINE = /^Rogo:\s/;
const STAMP_LINE = 'Grid check:';
const STAMP_BLOCKS = ['> **Run rules:**', '> **SOLID requirements:**'];

export interface PlanSection {
  readonly heading: Heading;
  // 0-based index of the heading's line in `PlanText.lines`, and of the line after the section.
  readonly start: number;
  readonly end: number;
}

export interface PlanText {
  readonly lines: readonly string[];
  // Every heading of the plan, fenced code left out.
  readonly headings: readonly Heading[];
  readonly title: string | null;
  readonly header: { readonly text: string; readonly line: number } | null;
  readonly grid: PlanSection | null;
  readonly areas: readonly PlanSection[];
  readonly workItems: readonly PlanSection[];
  readonly format: string | null;
}

// The section `heading` opens: to the next heading of its level or above.
export function sectionOf(
  all: readonly Heading[],
  heading: Heading,
  lineCount: number,
): PlanSection {
  const next = all.find((h) => h.line > heading.line && h.level <= heading.level);
  return { heading, start: heading.line - 1, end: next === undefined ? lineCount : next.line - 1 };
}

export function readPlanText(planText: string): PlanText {
  const text = planText.startsWith(BOM) ? planText.slice(BOM.length) : planText;
  const lines = splitLines(text);
  const all = headings(text);
  const firstSecond = all.find((h) => h.level === 2);
  const before = firstSecond === undefined ? lines.length : firstSecond.line - 1;
  const headerIndex = lines.slice(0, before).findIndex((line) => HEADER_LINE.test(line.trim()));
  const second = all.filter((h) => h.level === 2);
  const gridHeading = second.find((h) => h.text.trim().toLowerCase() === GRID_HEADING);
  const title = all.find((h) => h.level === 1)?.text ?? null;
  return {
    lines,
    headings: all,
    title,
    header:
      headerIndex === -1
        ? null
        : { text: (lines.at(headerIndex) ?? '').trim(), line: headerIndex + 1 },
    grid: gridHeading === undefined ? null : sectionOf(all, gridHeading, lines.length),
    format:
      lines
        .slice(0, before)
        .map((line) => FORMAT_LINE.exec(line.trim())?.[1]?.trim())
        .find((value) => value !== undefined) ?? null,
    areas: second
      .filter((h) => AREA_HEADING.test(h.text.replaceAll(NEW_MARK, '').trim()))
      .map((h) => sectionOf(all, h, lines.length)),
    workItems: second
      .filter((h) => ITEM_HEADING.test(h.text.trim()))
      .map((h) => sectionOf(all, h, lines.length)),
  };
}

// The lines of a section with the stamps left out: the parser reads none of them either.
export function unstamped(lines: readonly string[]): string[] {
  const kept: string[] = [];
  let inStamp = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (inStamp && trimmed.startsWith('>')) continue;
    inStamp = STAMP_BLOCKS.some((start) => trimmed.startsWith(start));
    if (inStamp || trimmed.startsWith(STAMP_LINE)) continue;
    kept.push(line);
  }
  return kept;
}

// A table row's cells, trimmed; null when the line is not a row.
export function tableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  const cells = trimmed.split('|');
  cells.shift();
  if (cells.length > 0 && (cells.at(-1) ?? '').trim() === '') cells.pop();
  return cells.map((cell) => cell.trim());
}

export function isSeparatorRow(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}

function canonicalLine(line: string): string {
  const cells = tableCells(line);
  if (cells === null) return line.trimEnd();
  const shown = isSeparatorRow(cells) ? cells.map(() => '---') : cells;
  return `| ${shown.join(' | ')} |`;
}

// The canonical text of a plan's Rogo sections (the header above).
export function canonicalRogoText(planText: string): string {
  const plan = readPlanText(planText);
  const sections = [
    ...(plan.grid === null ? [] : [plan.grid]),
    ...plan.areas,
    ...plan.workItems,
  ].toSorted((a, b) => a.start - b.start);
  const raw = [
    ...(plan.header === null ? [] : [plan.header.text]),
    ...(plan.format === null ? [] : [`Rogo format: ${plan.format}`]),
    '',
    ...sections.flatMap((section) => [
      ...unstamped(plan.lines.slice(section.start, section.end)),
      '',
    ]),
  ].map((line) => canonicalLine(line));
  const out: string[] = [];
  for (const line of raw) {
    if (line === '' && (out.length === 0 || out.at(-1) === '')) continue;
    out.push(line);
  }
  while (out.at(-1) === '') out.pop();
  return out.join('\n');
}

// `sha256:<hex>` over the version and the canonical text.
export function planDigest(planText: string): string {
  const versioned = `${PLAN_DIGEST_VERSION}\n${canonicalRogoText(planText)}`;
  return `sha256:${sha256(versioned)}`;
}
