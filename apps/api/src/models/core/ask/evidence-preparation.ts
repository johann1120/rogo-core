// Immutable evidence selection and wire-size preparation; no session coverage lives here.
import { splitLines, truncate } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { EVIDENCE_SUPPORT_POLICY } from '../../../agent-execution/core/domain/execution-budget.js';
import {
  type ItemPage,
  pageItems,
  parseCursor,
} from '../../../agent-execution/core/ports/session-tool-pager.js';
import { sessionToolResultSize } from '../../../agent-execution/core/ports/session-tool-response.js';
import {
  type SessionToolDefinition,
  ToolCallRefusedError,
} from '../../../agent-execution/core/ports/session-tools.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { AskEvidencePart } from './types.js';

export const EVIDENCE_RESPONSE_CHARS = 48_000;
export const EVIDENCE_PAGE_CHARS = 40_000;
export const EVIDENCE_ARGUMENT_BYTES = EVIDENCE_SUPPORT_POLICY.maxArgumentBytes;
const NAME_CHARS = 512;
export class EvidencePreparationError extends ToolCallRefusedError {
  readonly code = 'evidence_envelope';
}
export interface PreparedEvidencePart {
  readonly source: Readonly<AskEvidencePart>;
  readonly name: string;
  readonly lines: number;
}
export interface EvidencePreparation {
  readonly requiredReadTurns: number;
  readonly requiredWireBytes: number;
  readonly toolDefinitionBytes: number;
  readonly manifestIds: readonly string[];
  readonly requiredParts: number;
  readonly totalCharacters: number;
}
export function evidenceResultFits(value: unknown): boolean {
  return sessionToolResultSize(value).characters <= EVIDENCE_RESPONSE_CHARS;
}
function metadataCharactersOf(source: AskEvidencePart, maximum: number): number {
  let size = source.name.length;
  if (size > maximum) return size;
  for (const ids of [source.provenance?.snapshotIds ?? [], source.provenance?.sourceIds ?? []]) {
    for (const id of ids) {
      size += id.length + 3; // JSON quotes/separator count even empty identifiers.
      if (size > maximum) return size;
    }
  }
  return size;
}
export function prepareEvidenceParts(
  sources: readonly AskEvidencePart[],
): readonly PreparedEvidencePart[] {
  const policy = EVIDENCE_SUPPORT_POLICY;
  if (sources.length > policy.maxParts)
    throw new EvidencePreparationError('Unsupported evidence envelope: too many selected parts.');
  let characters = 0;
  let metadataCharacters = 0;
  for (const source of sources) {
    characters += source.content.length;
    metadataCharacters += metadataCharactersOf(
      source,
      policy.maxNameCharacters - metadataCharacters,
    );
    if (characters > policy.maxCharacters || metadataCharacters > policy.maxNameCharacters)
      throw new EvidencePreparationError(
        'Unsupported evidence envelope: content or name/provenance limits were exceeded.',
      );
  }
  const names = new Set<string>();
  const parts = sources.map((original): PreparedEvidencePart => {
    if (names.has(original.name))
      throw new ToolCallRefusedError(`Duplicate evidence part: ${truncate(original.name, 120)}`);
    names.add(original.name);
    const source = Object.freeze({
      name: original.name,
      content: original.content,
      ...(original.required === undefined ? {} : { required: original.required }),
      ...(original.provenance === undefined
        ? {}
        : {
            provenance: Object.freeze({
              snapshotIds: Object.freeze([...original.provenance.snapshotIds]),
              sourceIds: Object.freeze([...original.provenance.sourceIds]),
            }),
          }),
    });
    return Object.freeze({
      source,
      name: source.name.length > NAME_CHARS ? `part:${sha256(source.name)}` : source.name,
      lines: splitLines(source.content).length,
    });
  });
  if (new Set(parts.map((part) => part.name)).size !== parts.length)
    throw new ToolCallRefusedError('Evidence part aliases must be unique.');
  return Object.freeze(parts);
}
export function evidenceIndexEntry(part: PreparedEvidencePart) {
  return {
    name: part.name,
    characters: part.source.content.length,
    lines: part.lines,
    required: part.source.required !== false,
    ...(part.source.provenance === undefined
      ? {}
      : { provenanceId: sha256(canonicalJson(part.source.provenance)) }),
    ...(part.name === part.source.name
      ? {}
      : { originalName: truncate(part.source.name, 80), nameCharacters: part.source.name.length }),
  };
}
export function evidenceIndexPage(
  parts: readonly PreparedEvidencePart[],
  offset: number,
  fits = evidenceResultFits,
) {
  // Whole entries through the one pager (model-step-tools 1.2); an entry that no page can hold is
  // an empty page at the same offset, which the server answers as its budget spent.
  const entries = parts.map((part) => evidenceIndexEntry(part));
  const render = (page: ItemPage<ReturnType<typeof evidenceIndexEntry>>) => ({
    parts: page.items,
    total: parts.length,
    nextOffset: page.next === null ? null : parseCursor(page.next).item,
  });
  try {
    return pageItems(entries, {
      cursor: String(Math.min(offset, parts.length)),
      limit: { serializedResultChars: EVIDENCE_RESPONSE_CHARS },
      fits,
      render,
    });
  } catch (error) {
    if (!(error instanceof ToolCallRefusedError)) throw error;
    return { parts: [], total: parts.length, nextOffset: offset < parts.length ? offset : null };
  }
}
export function evidenceReadPage(
  part: PreparedEvidencePart,
  field: 'content' | 'name',
  offset: number,
  maximum = EVIDENCE_PAGE_CHARS,
  fits = evidenceResultFits,
) {
  const source = field === 'name' ? part.source.name : part.source.content;
  const result = (size: number) => ({
    name: part.name,
    field,
    offset,
    content: source.slice(offset, offset + size),
    total: source.length,
    nextOffset: offset + size < source.length ? offset + size : null,
  });
  let lower = 0;
  let upper = Math.min(maximum, source.length - offset);
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    if (fits(result(middle))) lower = middle;
    else upper = middle - 1;
  }
  return result(lower);
}

function readRequirement(
  part: PreparedEvidencePart,
  field: 'content' | 'name',
): { calls: number; bytes: number } {
  const source = field === 'name' ? part.source.name : part.source.content;
  let offset: number | null = 0;
  let calls = 0;
  let bytes = 0;
  if (source.length === 0) return { calls, bytes };
  while (offset !== null) {
    const page = evidenceReadPage(part, field, offset);
    if (page.content.length === 0)
      throw new EvidencePreparationError(
        'The evidence response limit cannot serve a selected part.',
      );
    calls += 1;
    bytes += sessionToolResultSize(page).bytes;
    offset = page.nextOffset;
  }
  return { calls, bytes };
}
export function evidencePreparation(
  parts: readonly PreparedEvidencePart[],
  tools: readonly SessionToolDefinition[],
): EvidencePreparation {
  let requiredReadTurns = 0;
  let requiredWireBytes = 0;
  let offset: number | null = 0;
  while (offset !== null) {
    const page = evidenceIndexPage(parts, offset);
    if (page.parts.length === 0 && page.nextOffset !== null)
      throw new EvidencePreparationError('The evidence response limit cannot serve its index.');
    requiredReadTurns += 1;
    requiredWireBytes += sessionToolResultSize(page).bytes;
    offset = page.nextOffset;
  }
  for (const part of parts) {
    if (part.source.required === false) continue;
    const content = readRequirement(part, 'content');
    requiredReadTurns += content.calls;
    requiredWireBytes += content.bytes;
    if (part.name !== part.source.name) {
      const name = readRequirement(part, 'name');
      requiredReadTurns += name.calls;
      requiredWireBytes += name.bytes;
    }
  }
  const toolDefinitionBytes = Buffer.byteLength(
    JSON.stringify(
      tools.map((tool) => ({
        name: `mcp__rogo_ask_evidence__${tool.name}`,
        description: tool.description,
        inputSchema: z.toJSONSchema(z.object(tool.inputSchema)),
      })),
    ),
    'utf8',
  );
  return Object.freeze({
    requiredReadTurns,
    requiredWireBytes,
    toolDefinitionBytes,
    manifestIds: Object.freeze(
      [...new Set(parts.flatMap((part) => part.source.provenance?.snapshotIds ?? []))].toSorted(
        (a, b) => a.localeCompare(b),
      ),
    ),
    requiredParts: parts.filter((part) => part.source.required !== false).length,
    totalCharacters: parts.reduce((sum, part) => sum + part.source.content.length, 0),
  });
}
