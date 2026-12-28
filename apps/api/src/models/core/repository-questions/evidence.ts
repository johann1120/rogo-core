import path from 'node:path';
import type { SessionEventBody } from '@rogo/api-schemas';
import { isRecord, normalizeRepoPath, splitLines } from '@rogo/api-schemas/primitives';
import { historyEvent } from '../../../shared/core/domain/question-history.js';
import type { RepositoryCitation } from '../ports/RepositoryQuestions.port.js';

interface Call {
  operation: string;
  file: string | null;
  duplicate: boolean;
  start: number;
}
function contentOf(summary: string): string {
  if (!summary.startsWith('{') && !summary.startsWith('[')) return summary;
  const parsed: unknown = JSON.parse(summary);
  if (Array.isArray(parsed))
    return parsed
      .map((v: unknown) =>
        typeof v === 'object' && v && 'text' in v && typeof v.text === 'string'
          ? contentOf(v.text)
          : '',
      )
      .join('\n');
  if (typeof parsed !== 'object' || !parsed || !('content' in parsed)) return '';
  return typeof parsed.content === 'string'
    ? parsed.content
    : contentOf(JSON.stringify(parsed.content));
}

export class ReadEvidence {
  private readonly calls = new Map<string, Call>();
  private readonly reads = new Map<string, Map<number, string>>();
  private readonly seen = new Set<string>();
  private unsafe = false;
  constructor(private readonly root: string) {}
  observe(event: SessionEventBody) {
    if (event.kind === 'tool.started') {
      this.start(event);
      return;
    }
    if (event.kind !== 'tool.ended') return;
    const call = this.calls.get(event.refId);
    if (!call) return;
    this.calls.delete(event.refId);
    const summary = event.summary ?? '';
    const ok = event.outcome === 'ok';
    historyEvent({
      cause: ok ? undefined : 'tool_error',
      resultCount: ok ? splitLines(summary).length : 0,
      unit: 'summary_lines',
      stage: 'tool',
      operation: call.operation,
      callId: event.refId,
      result: ok ? 'ok' : 'refused',
      duplicate: call.duplicate,
      bytes: Buffer.byteLength(summary),
      durationMs: Date.now() - call.start,
    });
    if (!call.file || !ok) return;
    let text: string;
    try {
      text = contentOf(summary);
    } catch (error) {
      historyEvent({
        stage: 'evidence',
        operation: 'parse',
        result: 'refused',
        cause: error instanceof SyntaxError ? 'incomplete_result' : 'invalid_result',
      });
      return;
    }
    const lines = this.reads.get(call.file) ?? new Map<number, string>();
    for (const line of splitLines(text)) {
      const match = /^\s*(\d+)(?:→|\t|: )(.*)$/u.exec(line);
      if (match) lines.set(Number(match[1]), match[2] ?? '');
    }
    this.reads.set(call.file, lines);
  }
  finish(cancelled: boolean) {
    for (const [callId, call] of this.calls) {
      historyEvent({
        stage: 'tool',
        operation: call.operation,
        callId,
        result: cancelled ? 'cancelled' : 'failed',
        cause: 'missing_result',
        durationMs: Date.now() - call.start,
      });
    }
    this.calls.clear();
  }
  covers({ path: filename, fromLine, toLine }: RepositoryCitation) {
    const lines = this.reads.get(filename);
    if (this.unsafe || !lines || fromLine > toLine || toLine - fromLine >= lines.size) return false;
    for (let n = fromLine; n <= toLine; n++) if (!lines.has(n)) return false;
    return true;
  }
  matches(citation: RepositoryCitation, source: string | null) {
    if (source === null || !this.covers(citation)) return false;
    const lines = splitLines(source);
    const delivered = this.reads.get(citation.path);
    for (let n = citation.fromLine; n <= citation.toLine; n++)
      if (lines.at(n - 1) !== delivered?.get(n)) return false;
    return true;
  }
  private start(event: Extract<SessionEventBody, { kind: 'tool.started' }>) {
    const raw = event.input ?? {};
    const tool = raw['tool'];
    const args = raw['arguments'];
    const wrapped =
      raw['server'] === 'repository' &&
      typeof tool === 'string' &&
      event.toolName === `repository: ${tool}` &&
      isRecord(args);
    const operation = wrapped ? tool : (event.toolName.split('__').at(-1) ?? 'unknown');
    const input = wrapped ? args : raw;
    const value = input['file_path'] ?? input['path'];
    const read = operation === 'Read' || operation === 'read_file';
    const relative =
      typeof value === 'string' && path.isAbsolute(value) ? path.relative(this.root, value) : value;
    const file = read && typeof relative === 'string' ? normalizeRepoPath(relative) : null;
    if (read && (!file || file.split('/').includes('.git'))) this.unsafe = true;
    const key = JSON.stringify([operation, input]);
    const duplicate = this.seen.has(key);
    this.seen.add(key);
    this.calls.set(event.refId, { operation, file, duplicate, start: Date.now() });
    historyEvent({ stage: 'tool', operation, callId: event.refId, result: 'started', duplicate });
  }
}
