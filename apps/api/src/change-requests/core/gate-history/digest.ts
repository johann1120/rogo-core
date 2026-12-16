// One trail entry as the history shows it (_plans/gate-cycle-history.md).
// A structured payload goes to its contract's `historyDigest`; a `.md`
// verdict or report, an end marker and a refused submit each have one fixed
// reading. Messages only — never a session's turns.

import { firstLine, isRecord, splitLines } from '@rogo/api-schemas/primitives';

import { activityTypeDefinition } from '../activities/activity-types.js';
import { parseMarker } from '../deliverables/markers.js';
import { parseVerdict } from '../deliverables/verdict.js';
import { BROWSER_EVIDENCE_HEADING } from '../domain/browser-verification.js';
import type {
  HistoryDigest,
  HistoryDigestContext,
  StructuredContract,
} from '../structured-contract/contract.js';
import { firstSentence, verdictWord } from '../structured-contract/history-text.js';
import { listStructuredContracts } from '../structured-contract/registry.js';

import type { TrailEntry } from './trail.js';

const REPORT_LINE = /^RESULT:\s*(passed|failed)\s*$/im;
// A verifier's failing command, as `infrastructure/agents/system/verify.ts`
// writes it: `$ <command> (exit <n>)`.
const COMMAND_LINE = /^\$ .+\(exit -?\d+\)\s*$/;

export function digestEntry(entry: TrailEntry, ctx: HistoryDigestContext): HistoryDigest {
  const result = entry.result;
  switch (result.kind) {
    case 'json': {
      return payloadDigest(entry.activityType, result.payload, ctx);
    }
    case 'md': {
      return mdDigest(result.content, ctx);
    }
    case 'marker': {
      const marker = parseMarker(result.content);
      const status = marker?.status ?? 'failed';
      const reason = firstLine(marker?.reason ?? '');
      const headline = reason === '' ? status : `${status} — ${reason}`;
      return { headline, oneLine: status, lines: [] };
    }
    case 'refused': {
      const reason = firstLine(result.content);
      return {
        headline: reason === '' ? 'submit refused' : `submit refused — ${reason}`,
        oneLine: 'submit refused',
        lines: [],
      };
    }
  }
}

// The finding ids an L3 refuter killed: `refuted`, and `unevaluable`, which
// the gate treats the same (a finding nobody can evaluate cannot be acted on).
export function refutedIdsOf(refuter: TrailEntry | null): Set<string> {
  if (refuter?.result.kind !== 'json') return new Set();
  const verdicts = asRecord(refuter.result.payload)?.['verdicts'];
  if (!Array.isArray(verdicts)) return new Set();
  const out = new Set<string>();
  for (const v of verdicts) {
    const row = asRecord(v);
    const id = row?.['findingId'];
    const outcome = row?.['outcome'];
    if (typeof id === 'string' && (outcome === 'refuted' || outcome === 'unevaluable')) out.add(id);
  }
  return out;
}

function payloadDigest(
  activityType: string,
  payload: unknown,
  ctx: HistoryDigestContext,
): HistoryDigest {
  const contract = contractFor(activityType);
  if (contract?.historyDigest !== undefined) {
    const parsed = (contract.storedSchema ?? contract.schema).safeParse(payload);
    if (parsed.success) return contract.historyDigest(parsed.data, ctx);
  }
  return genericDigest(payload);
}

// A contract without a digest of its own, or a payload its schema no longer
// reads: the fields every payload tends to have, first sentence each.
function genericDigest(payload: unknown): HistoryDigest {
  const record = asRecord(payload) ?? {};
  const decision = record['verdict'] ?? record['decision'];
  const lines = [firstSentence(record['summary']), firstSentence(record['comments'])].filter(
    (line) => line !== '',
  );
  const headline =
    typeof decision === 'string' ? verdictWord(decision) : (lines.shift() ?? 'delivered');
  return { headline, oneLine: headline, lines };
}

function mdDigest(content: string, ctx: HistoryDigestContext): HistoryDigest {
  const verdict = parseVerdict(content);
  if (verdict !== null) {
    const word = verdictWord(verdict.outcome);
    const comments = verdict.comments ?? '';
    return {
      headline: word,
      oneLine: word,
      lines: ctx.detail === 'full' ? nonEmptyLines(comments) : optional(firstLine(comments)),
    };
  }
  const report = reportOf(content);
  if (report !== null) {
    if (report.passed) return { headline: 'pass', oneLine: 'pass', lines: report.browserLines };
    return {
      headline: 'fail',
      oneLine: 'fail',
      lines:
        ctx.detail === 'full'
          ? nonEmptyLines(report.body)
          : [
              ...failedLines(
                report.body.split(BROWSER_EVIDENCE_HEADING)[0] ?? '',
                report.commands,
                ctx,
              ),
              ...report.browserLines,
            ],
    };
  }
  const first = firstLine(content);
  return { headline: first === '' ? 'delivered' : first, oneLine: 'delivered', lines: [] };
}

// A system step's `result.md` (`RESULT: passed|failed` + free text): whether
// it passed, its body, and the `$ <command> (exit <n>)` lines in it — the
// commands that failed, or on a verifier's pass the ones that passed. Null
// when the file is not a report.
export function reportOf(
  content: string,
): { passed: boolean; body: string; commands: string[]; browserLines: string[] } | null {
  const report = REPORT_LINE.exec(content);
  if (report?.[1] === undefined) return null;
  const body = content.replace(REPORT_LINE, '');
  return {
    passed: report[1].toLowerCase() === 'passed',
    body,
    commands: nonEmptyLines(body).filter((line) => COMMAND_LINE.test(line)),
    browserLines: body.includes(`\n${BROWSER_EVIDENCE_HEADING}\n`)
      ? nonEmptyLines(body.slice(body.lastIndexOf(`\n${BROWSER_EVIDENCE_HEADING}\n`) + 1))
      : [],
  };
}

// A failed report: all of it in the newest round, else the commands that
// failed — or its first line when it names none.
function failedLines(body: string, commands: string[], ctx: HistoryDigestContext): string[] {
  if (ctx.detail === 'full') return nonEmptyLines(body);
  return commands.length > 0 ? commands : optional(firstLine(body));
}

// The contract an activity type's records are read with: the one that names it, else the one its
// registry definition names — a retired type (a design review's concern lens) is served by no
// contract now, and its past records still read through the contract they were written under.
function contractFor(activityType: string): StructuredContract | undefined {
  const contracts = listStructuredContracts();
  const serving = contracts.find(
    (c) => c.activityType === activityType || c.alsoServes?.includes(activityType) === true,
  );
  if (serving !== undefined) return serving;
  const id = activityTypeDefinition(activityType)?.structuredContract;
  return id === undefined ? undefined : contracts.find((c) => c.id === id);
}

function nonEmptyLines(text: string): string[] {
  return splitLines(text)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
}

function optional(line: string): string[] {
  return line === '' ? [] : [line];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
