// Obligation-ledger probe (design-review-convergence Phase 7, 7.2a): the list one activity owes
// for a repo's `_rogo/` documents, read-only, before anything depends on it.
//
//   pnpm obligations:list --repo <path> --activity <type>
//        [--areas a,b] [--paths p,q] [--kind <request kind>] [--rigor minimal|full] [--json]
//
// It runs the probe the delivered-obligations baseline pins (`obligations-probe.ts`): the
// functions the pipeline calls, in the pipeline's order. `--areas` is expanded the way delivery
// expands a CR's classification; the first is the primary.
//
// Prints per obligation its id, level and text (one line, truncated), grouped by document with
// why the document was selected, and the ledger digest — two runs, or a doer and a reviewer,
// compare by that one value.

import path from 'node:path';
import process from 'node:process';

import type { Rigor } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';

import { activityTypeDefinition } from '../src/change-requests/core/activities/activity-types.js';
import type { DocumentProfileEntry } from '../src/governance/core/document-driven-governance/profile.js';
import type { DocumentActivityFacts } from '../src/governance/core/document-driven-governance/select.js';
import { effectiveSeverity } from '../src/governance/core/document-driven-governance/select.js';
import { openProbeRepo, probeActivity, probeCrFacts } from './obligations-probe.js';

const args = process.argv.slice(2);

function flag(name: string): string | null {
  const at = args.indexOf(`--${name}`);
  if (at === -1) return null;
  const value = args[at + 1];
  return value === undefined || value.startsWith('--') ? null : value;
}

function list(name: string): string[] | null {
  const value = flag(name);
  if (value === null) return null;
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

function rigorOf(value: string | null): Rigor | null {
  if (value === null || value === 'minimal' || value === 'full') return value;
  return fail(`--rigor must be minimal or full, not '${value}'`);
}

function fail(message: string): never {
  console.error(`obligations:list: ${message}`);
  console.error(
    'usage: pnpm obligations:list --repo <path> --activity <type> [--areas a,b] [--paths p,q] [--kind <request kind>] [--rigor minimal|full] [--json]',
  );
  process.exit(2);
}

const repoArg = flag('repo') ?? fail('--repo is required');
const activityType = flag('activity') ?? fail('--activity is required');
const definition =
  activityTypeDefinition(activityType) ?? fail(`'${activityType}' is not an activity type`);
const rigorArg = rigorOf(flag('rigor'));
const json = args.includes('--json');

// Relative paths resolve against where `pnpm obligations:list` ran (INIT_CWD).
const repo = path.resolve(process.env['INIT_CWD'] ?? process.cwd(), repoArg);
const areas = list('areas');
const paths = list('paths');

const { index, source } = await openProbeRepo(repo);
const crFacts = await probeCrFacts(source, { areas, requestKind: flag('kind'), rigor: rigorArg });
const { profile, ledger } = probeActivity(index, definition, crFacts, paths);

// Why a delivered document reached this activity: the `activities` key that addresses it, or
// the concerns it shares — and the axes it is scoped by.
function whySelected(doc: DocumentProfileEntry, activity: DocumentActivityFacts): string {
  const key = [activity.type, activity.role].find((k) => k in doc.activities);
  const via =
    key === undefined
      ? `concerns ${doc.concerns.filter((c) => activity.concerns.includes(c)).join(',')}`
      : `activities.${key}`;
  const scope = [
    doc.functionalAreas.length > 0 && `areas[${doc.functionalAreas.join(',')}]`,
    doc.paths.length > 0 && `paths[${String(doc.paths.length)}]`,
    doc.excludePaths.length > 0 && `excludePaths[${String(doc.excludePaths.length)}]`,
    doc.requestKinds.length > 0 && `kinds[${doc.requestKinds.join(',')}]`,
    doc.minRigor !== undefined && `minRigor ${doc.minRigor}`,
  ].filter((part): part is string => part !== false);
  const scoped = scope.length > 0 ? 'scoped '.concat(scope.join(' ')) : 'unscoped';
  return `${via}; ${scoped}`;
}

const notes: string[] = [];
if (paths !== null && definition.documentPaths === undefined) {
  notes.push(
    `${activityType} declares no documentPaths: the pipeline delivers it the superset (paths unknown); --paths is applied here as if its files were known`,
  );
}
if (paths === null && definition.documentPaths !== undefined) {
  notes.push(
    `${activityType} reads documentPaths '${definition.documentPaths}': the pipeline re-applies paths once its files are known; without --paths this is the superset`,
  );
}

const documents = profile.entries.map((entry) => ({
  id: entry.id,
  title: entry.title,
  kind: entry.kind,
  severity: effectiveSeverity(entry),
  status: entry.status,
  sourceFile: entry.sourceFile,
  why: whySelected(entry, definition),
  matchedBy: entry.matchedBy,
}));

if (json) {
  // No process.exit here: on a pipe it would cut stdout off at the first 64 KB.
  console.log(
    JSON.stringify(
      {
        repo,
        activity: { type: definition.type, role: definition.role, concerns: definition.concerns },
        facts: crFacts,
        changedPaths: paths,
        notes,
        documents,
        ledger,
      },
      null,
      2,
    ),
  );
} else {
  printText();
}

function printText(): void {
  const count = (level: string): number =>
    ledger.obligations.filter((item) => item.level === level).length;
  console.log(`obligations:list — ${definition.type} (${definition.role}) · ${repo}`);
  console.log(
    `facts: areas=${areas?.join(',') ?? '—'} paths=${paths?.join(',') ?? '—'} kind=${crFacts.requestKind ?? '—'} rigor=${crFacts.rigor ?? '—'}`,
  );
  for (const note of notes) console.log(`note: ${note}`);
  if (index.warnings.length > 0) console.log(`compile warnings: ${String(index.warnings.length)}`);
  console.log(
    `ledger ${ledger.digest} · ${String(ledger.obligations.length)} obligations (must ${String(count('must'))} · judgement ${String(count('judgement'))} · explain ${String(count('explain'))} · non-blocking ${String(count('non-blocking'))} · guideline ${String(count('guideline'))}) · ${String(documents.length)} documents`,
  );

  for (const doc of documents) {
    console.log('');
    console.log(
      `${doc.id} — ${doc.title}  [${doc.kind} · ${doc.severity} · ${doc.status}]  ${doc.sourceFile}`,
    );
    console.log(
      `  why: ${doc.why}; matchedBy ${oneLine(doc.matchedBy.join(','), 70)} (${String(doc.matchedBy.length)})`,
    );
    const items = ledger.obligations.filter((item) => item.documentId === doc.id);
    if (items.length === 0) console.log('  (no obligations)');
    for (const item of items) {
      console.log(
        `  ${item.id.padEnd(doc.id.length + 4)} ${item.level.padEnd(9)} ${oneLine(item.text, 110)}`,
      );
    }
  }
}
