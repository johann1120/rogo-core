// Part `transcript`: each model session's harness transcript files, subagents' included, read
// through the CR store's copy (one-cr-store 7.3), secret-scrubbed by value and gzipped — every prompt, every draft submit and its rejection, every
// tool input and result in full (_plans/cr-retro/run-analysis-service.md, 4.2). The record keeps
// them whatever CAPTURE_AGENT_CONTENT says (operator decision, 2026-10-04).

import {
  scrubSecretsInString,
  scrubTranscriptLine,
} from '../../../../agent-execution/core/domain/agent-trace-redaction.js';
import type { Gap } from '../domain/manifest.js';
import { blobPart } from '../domain/part.js';
import type { SessionRows } from '../domain/sources.js';
import type {
  HarnessTranscripts,
  TranscriptRead,
  TranscriptSource,
} from '../ports/HarnessTranscripts.port.js';
import {
  type Assembled,
  type AssembledPart,
  type AttemptAssembler,
  type AttemptInput,
  expectedGap,
  gap,
  thrownGap,
} from './assembler.js';

export const TRANSCRIPT_KIND = 'transcript';

// A transcript scrubbed: line by line through the parsed JSON for `.jsonl`/`.json`, as text for
// anything else. Not UTF-8 (a binary file a harness kept) is left out of the scrub's reach: it is
// stored as it is.
export function scrubTranscript(relative: string, content: Uint8Array): Uint8Array {
  const text = Buffer.from(content).toString('utf8');
  if (text.includes('�')) return content;
  const scrubbed = /\.jsonl?$/.test(relative)
    ? text
        .split('\n')
        .map((line) => scrubTranscriptLine(line))
        .join('\n')
    : scrubSecretsInString(text);
  return Buffer.from(scrubbed, 'utf8');
}

export function transcriptAssembler(transcripts: HarnessTranscripts): AttemptAssembler {
  return {
    kind: TRANSCRIPT_KIND,
    async assemble({ rows, key }: AttemptInput): Promise<Assembled> {
      const role = `transcripts/${key}`;
      if (rows.sessions.length === 0) return { parts: [], gaps: [noSessionGap(role, rows.mode)] };
      const parts: AssembledPart[] = [];
      const gaps: Gap[] = [];
      let retry = false;
      for (const session of rows.sessions) {
        const read = await readSession(
          transcripts,
          `${role}/${session.id}`,
          { changeRequestId: rows.changeRequestId, activityRecordId: rows.activityRecordId },
          session,
          rows.mode,
        );
        parts.push(...read.parts);
        gaps.push(...read.gaps);
        retry ||= read.retry === true;
      }
      return { parts, gaps, ...(retry && { retry }) };
    },
  };
}

function noSessionGap(role: string, mode: string): Gap {
  if (mode === 'user_session') {
    return expectedGap(role, TRANSCRIPT_KIND, 'user_session', "the person's own editor ran it");
  }
  if (mode === 'auto_session') {
    return expectedGap(
      role,
      TRANSCRIPT_KIND,
      'hosted_session',
      'the conversation is on its tickets',
    );
  }
  return expectedGap(role, TRANSCRIPT_KIND, 'no_model', 'no model ran');
}

async function readSession(
  transcripts: HarnessTranscripts,
  role: string,
  attempt: Pick<TranscriptSource, 'changeRequestId' | 'activityRecordId'>,
  session: SessionRows,
  mode: string,
): Promise<Assembled> {
  const files = session.transcriptFiles ?? [];
  if (files.length === 0) {
    const gapOf = mode === 'no_model' ? expectedGap : gap;
    return {
      parts: [],
      gaps: [gapOf(role, TRANSCRIPT_KIND, 'not_reported', 'the harness named no transcript file')],
    };
  }
  const parts: AssembledPart[] = [];
  const gaps: Gap[] = [];
  for (const [index, path] of files.entries()) {
    const read = await readPath(
      transcripts,
      role,
      { ...attempt, agentSessionId: session.id, path },
      index,
    );
    parts.push(...read.parts);
    gaps.push(...read.gaps);
    if (read.retry === true) return { parts, gaps, retry: true };
  }
  return { parts, gaps };
}

// One reported path. The first is the transcript itself; the rest (a session folder) exist
// only when the harness had something to put there, so their absence is no gap.
async function readPath(
  transcripts: HarnessTranscripts,
  role: string,
  source: TranscriptSource,
  index: number,
): Promise<Assembled> {
  let read: TranscriptRead;
  try {
    read = await transcripts.read(source);
  } catch (error) {
    return {
      parts: [],
      gaps: [thrownGap(role, TRANSCRIPT_KIND, 'unreadable', error)],
      retry: true,
    };
  }
  if (!read.found) {
    return {
      parts: [],
      gaps: index === 0 ? [gap(role, TRANSCRIPT_KIND, 'missing', source.path)] : [],
    };
  }
  const prefix = index === 0 ? '' : `${String(index)}/`;
  return {
    parts: read.files.map((file) => ({
      role: `${role}/${prefix}${file.relative}`,
      part: blobPart(TRANSCRIPT_KIND, scrubTranscript(file.relative, file.content)),
    })),
    gaps: read.tooLarge.map((tooLarge) => gap(role, TRANSCRIPT_KIND, 'too_large', tooLarge)),
  };
}
