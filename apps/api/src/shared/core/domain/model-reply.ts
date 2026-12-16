// Reading a model's JSON answer out of its final text
// (_plans/run-logging/run-logging-and-error-handling.md, 2.1). One result for every model answer
// a judge, a decision, an ask or an output parser reads: the value, or why there is none — with the
// parse or schema detail and a bounded, scrubbed excerpt of the reply, so a failure line and the
// stored record can say what the model actually answered. Where in the reply its JSON is, each
// caller names (`JsonReplyMode`, _plans/one-citation-reader-and-shared-helpers.md 6.5); the
// schema's issues read through the shared `schemaIssuesOf` (6.4). Portable: no Node import.

import { type SchemaIssueTextOptions, schemaIssuesOf } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';

import { failureEvidence } from './failure-evidence.js';

export type ReplyFailureKind = 'empty' | 'no_json' | 'not_json' | 'schema';

export type ReplyRead<T> =
  | { ok: true; value: T }
  | { ok: false; kind: ReplyFailureKind; detail: string; excerpt?: string };

// Where in a reply its JSON is.
export type JsonReplyMode =
  // The reply's first `{` to its last `}`: one object, bare or fenced, prose around it allowed. No
  // reply, or a blank one, is `empty`; one without a `{…}` is `no_json`. (The judges, decide.)
  | { readonly mode: 'first_object' }
  // The whole reply, trimmed, is one JSON value — an object, an array or a scalar — or a ``` fence
  // around the whole of it holds one (its opening line dropped). Anything else, a blank reply or
  // none included, is `not_json` with the parser's message: this mode fails `not_json` or `schema`
  // only. (`ask`.)
  | { readonly mode: 'whole_value' }
  // The first ```json fence, in reply order, whose body is an object holding `key`: the value at
  // `key`. With `orBareArray`, a fence whose body is an array answers too, as the array, in the
  // same walk, so the earlier fence wins. A fence whose body is not JSON is passed over; none
  // answering is `no_json`, no reply or a blank one `empty`. (The fenced-block output parser.)
  | { readonly mode: 'keyed_block'; readonly key: string; readonly orBareArray?: boolean };

export type JsonReplyOptions = JsonReplyMode & {
  // How a schema refusal's issues read in its `detail`. Default REPLY_ISSUE_TEXT.
  readonly issues?: SchemaIssueTextOptions;
};

// A schema refusal's issues as `path: message`, one per line, at most eight, then how many more.
export const REPLY_ISSUE_TEXT: SchemaIssueTextOptions = {
  separator: '\n',
  cap: 8,
  more: (unnamed) => `\n… ${String(unnamed)} more`,
};

type Extracted =
  | { ok: true; value: unknown }
  | { ok: false; kind: Exclude<ReplyFailureKind, 'schema'>; detail: string };

function parsed(body: string): Extracted {
  try {
    return { ok: true, value: JSON.parse(body) as unknown };
  } catch (error: unknown) {
    return {
      ok: false,
      kind: 'not_json',
      detail: `not JSON: ${errorMessage(error, 'unparsable')}`,
    };
  }
}

function firstObject(text: string): Extracted {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return { ok: false, kind: 'no_json', detail: 'the reply holds no JSON object' };
  }
  return parsed(text.slice(start, end + 1));
}

function wholeValue(text: string): Extracted {
  let body = text.trim();
  if (body.startsWith('```') && body.endsWith('```') && body.length > 6) {
    // Drop the opening fence line (```json) and the closing fence.
    const firstBreak = body.indexOf('\n');
    body = firstBreak === -1 ? '' : body.slice(firstBreak + 1, -3).trim();
  }
  return parsed(body);
}

// The body of each ```json fence in `text`, in order. indexOf rather than a regex, so a model's
// text has no backtracking surface.
export function* jsonFenceBodies(text: string): Generator<string> {
  let from = 0;
  for (;;) {
    const fence = text.indexOf('```json', from);
    if (fence === -1) return;
    const bodyStart = text.indexOf('\n', fence);
    if (bodyStart === -1) return;
    const close = text.indexOf('```', bodyStart + 1);
    if (close === -1) return;
    yield text.slice(bodyStart + 1, close);
    from = close + 3;
  }
}

function keyedBlock(text: string, key: string, orBareArray: boolean): Extracted {
  for (const body of jsonFenceBodies(text)) {
    const read = parsed(body);
    if (!read.ok) continue;
    const { value } = read;
    if (typeof value === 'object' && value !== null && key in value) {
      // key is the caller's own literal, not a model's text.
      // eslint-disable-next-line security/detect-object-injection
      return { ok: true, value: (value as Record<string, unknown>)[key] };
    }
    if (orBareArray && Array.isArray(value)) return { ok: true, value };
  }
  return { ok: false, kind: 'no_json', detail: `the reply holds no \`\`\`json block with ${key}` };
}

function extracted(text: string, options: JsonReplyMode): Extracted {
  switch (options.mode) {
    case 'first_object': {
      return firstObject(text);
    }
    case 'whole_value': {
      return wholeValue(text);
    }
    case 'keyed_block': {
      return keyedBlock(text, options.key, options.orBareArray === true);
    }
    default: {
      return options satisfies never;
    }
  }
}

// The JSON in `text`, found where `options.mode` says, checked against `schema`.
export function readJsonReply<S extends z.ZodType>(
  text: string | null | undefined,
  schema: S,
  options: JsonReplyOptions,
): ReplyRead<z.infer<S>> {
  const blank = text === null || text === undefined || text.trim() === '';
  if (blank && options.mode !== 'whole_value') {
    return { ok: false, kind: 'empty', detail: 'the reply was empty' };
  }
  const reply = text ?? '';
  const evidence = failureEvidence(reply);
  const excerpt = evidence === undefined ? {} : { excerpt: evidence };
  const found = extracted(reply, options);
  if (!found.ok) return { ...found, ...excerpt };
  const result = schema.safeParse(found.value);
  if (!result.success) {
    const detail = schemaIssuesOf(result.error, options.issues ?? REPLY_ISSUE_TEXT);
    return { ok: false, kind: 'schema', detail, ...excerpt };
  }
  return { ok: true, value: result.data };
}
