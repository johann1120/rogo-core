// What a model may see of a Rogo tool's answer (_plans/mvp-rework/12-authorize-by-permissions.md,
// "Redaction"): never people, grants, provider configuration or secrets. Applied by the
// conversation tool guard to every result and every refusal before the model reads it, whoever the
// person is — a viewer of the conversation reads the same turns. Pure.
//
//   People. A key walk: the values under a person key (`requestedBy`, `decidedBy`, `userId`, …), and
//     `by` where its nearest named parent is a decision, an action taken, an event's `data` or an
//     act's `output` (`conflict_status`' `decision.by`, `dispatch_report`'s `acted[].by`,
//     `resolve_conflict`'s output, `cr.gate.overridden`'s data) — never readiness `{ kind: 'ended',
//     by }`, which names no person. A person becomes `you` when it is the caller, else `person 1`,
//     `person 2`… in order of first appearance (`PeopleBook`). A `via:` id is parsed first, so a
//     person's own redo through a conversation is `you`. A System keeps its name: Systems are not
//     people. In free text (`cr_logs` lines, event text) the known subs — those seen in person keys,
//     the room's people and the caller — are replaced by the same names; nothing else is guessed at.
//   Secrets. The value-only scrub the transcript path uses, over every string: `previewToken` and
//     every `tokensIn` count are kept (a key rule would drop them).
//   Provider configuration. `provider_history` keeps only each change's `eventType`, `at` and its
//     person; a provider tool's `baseURL`, `account`, `headers`, `settings` or `apiKey` is dropped
//     should one appear.
//   Errors. A refusal's message goes through the same scrub; a code whose message carries what the
//     model may not see (`PROVIDER_UNREACHABLE`: the URL and an upstream body excerpt) is replaced
//     by a safe sentence — the original goes to the log only.

import { parseViaActorId } from '@rogo/api-schemas';
import { escapeRegex } from '@rogo/api-schemas/primitives';

import { SessionToolImage } from '../ports/session-tools.js';
import { scrubSecretsInValue } from './agent-trace-redaction.js';

// Keys whose value names a person, wherever they appear.
export const PERSON_KEYS: ReadonlySet<string> = new Set([
  'requestedBy',
  'approvedBy',
  'decidedBy',
  'grantedBy',
  'createdBy',
  'proposedBy',
  'proposer',
  'askedBy',
  'answeredBy',
  'openedBy',
  'changedBy',
  'updatedBy',
  'userId',
  'reporter',
]);

// `by` names a person under these parents: a decision, an action the Dispatcher took (`acted`), an
// event's `data`, an act's `output`, a cause's `identity` (04's `stepped_in` names who stepped in),
// a run audit's step-ins (`stepIns[].by`, `audit@8`: who stepped into the run).
export const PERSON_BY_PARENTS: ReadonlySet<string> = new Set([
  'decision',
  'acted',
  'data',
  'output',
  'identity',
  'stepIns',
  'source', // Saved stop provenance names the selecting person.
]);

// Keys ending in `By` that name no person, kept as they are: reviewers' disputes, predecessors,
// supersessions, caps.
export const NOT_PEOPLE_KEYS: ReadonlySet<string> = new Set([
  'disputedBy',
  'endedBy',
  'caughtBy',
  'supersededBy',
  'honouredBy',
  'implementedBy',
  'windowCappedBy',
  'owner',
  'by',
]);

// Provider configuration a provider tool never sends to a model.
const PROVIDER_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'baseURL',
  'account',
  'headers',
  'settings',
  'apiKey',
]);

const PROVIDER_TOOLS: ReadonlySet<string> = new Set([
  'providers_list',
  'provider_models',
  'provider_history',
]);

// Tools whose free text may hold a person's sub: log/event text and a work item's proposal origin.
const FREE_TEXT_TOOLS: ReadonlySet<string> = new Set(['cr_logs', 'cr_events', 'explain_work_item']);

// The name a person is given for a model: `you` for the caller, `person N` by first appearance.
// One book per conversation session (and per editor call); a resumed session rebuilds it by
// replaying what it can read of the transcript in order (`rebuild`), so the names stay the same.
export class PeopleBook {
  private readonly names = new Map<string, string>();
  private count = 0;

  constructor(readonly caller: string | null) {}

  // The book a resumed session starts from: the room's people in order of their first message, then
  // the people each earlier raw result named, in order. No map is stored.
  static rebuild(
    caller: string | null,
    roomPeople: readonly string[],
    earlierResults: readonly unknown[] = [],
  ): PeopleBook {
    const book = new PeopleBook(caller);
    for (const sub of roomPeople) book.nameOf(sub);
    for (const result of earlierResults) collectPeople(result, null, book);
    return book;
  }

  nameOf(sub: string): string {
    if (sub === this.caller) return 'you';
    const known = this.names.get(sub);
    if (known !== undefined) return known;
    this.count += 1;
    const name = `person ${String(this.count)}`;
    this.names.set(sub, name);
    return name;
  }

  // Every sub the book has named, the caller included: what free text is searched for.
  knownSubs(): string[] {
    return [...(this.caller === null ? [] : [this.caller]), ...this.names.keys()];
  }
}

export interface ToolRef {
  readonly toolset: string;
  readonly tool: string;
}

// What names a person inside a person object (`{ kind: 'person', id }`): replaced by `name`.
const IDENTITY_KEYS: readonly string[] = ['sub', 'id', 'name', 'email'];

// The person a value names, or null when it names none (a System, null, a number).
function personOf(value: unknown): string | null {
  if (typeof value === 'string') {
    if (value === '' || value.startsWith('system:')) return null;
    return parseViaActorId(value)?.sub ?? value;
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return personOfRecord(new Map(Object.entries(value as Record<string, unknown>)));
  }
  return null;
}

// A person object: `{ kind: 'person', id | name | … }`, or a recorded via actor shown as
// `{ kind: 'person_via_model', name: '<sub> via chat' }` (`actorName`), whose person is the sub.
function personOfRecord(record: ReadonlyMap<string, unknown>): string | null {
  const kind = record.get('kind');
  if (kind !== 'person' && kind !== 'person_via_model') return null;
  const named = IDENTITY_KEYS.map((key) => record.get(key)).find(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  if (named === undefined) return null;
  const sub = kind === 'person_via_model' ? named.replace(VIA_WORDS, '') : named;
  return parseViaActorId(sub)?.sub ?? sub;
}

// The words `actorName` puts after a via actor's sub (`@rogo/api-schemas`' `viaActorWords`).
const VIA_WORDS = / (?:via (?:chat|Claude Code|Codex)|for a Rogo step)$/;

function isPersonKey(key: string, parent: string | null): boolean {
  if (PERSON_KEYS.has(key)) return true;
  return key === 'by' && parent !== null && PERSON_BY_PARENTS.has(parent);
}

// A person value with its identity replaced by the book's name; a list of people, each.
function renamed(value: unknown, book: PeopleBook): unknown {
  if (Array.isArray(value)) return value.map((item) => renamed(item, book));
  const sub = personOf(value);
  if (sub === null) return value;
  if (typeof value === 'string') return book.nameOf(sub);
  const rest = Object.entries(value as Record<string, unknown>).filter(
    ([key]) => !IDENTITY_KEYS.includes(key),
  );
  return { ...Object.fromEntries(rest), name: book.nameOf(sub) };
}

// Names each person a person key's value holds (one, or a list).
function namePeopleIn(value: unknown, book: PeopleBook): void {
  for (const item of Array.isArray(value) ? value : [value]) {
    const sub = personOf(item);
    if (sub !== null) book.nameOf(sub);
  }
}

// Walks the value naming each person it finds, without changing it (`PeopleBook.rebuild`).
function collectPeople(value: unknown, parent: string | null, book: PeopleBook): void {
  if (Array.isArray(value)) {
    for (const item of value) collectPeople(item, parent, book);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isPersonKey(key, parent)) namePeopleIn(child, book);
    else collectPeople(child, key, book);
  }
}

// `parent` is the nearest named key above (array indices are skipped).
function walk(value: unknown, parent: string | null, book: PeopleBook, ref: ToolRef): unknown {
  if (Array.isArray(value)) return value.map((item) => walk(item, parent, book, ref));
  if (value instanceof Date) return value.toJSON();
  if (value === null || typeof value !== 'object') return value;
  const dropsConfig = PROVIDER_TOOLS.has(ref.tool);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !(dropsConfig && PROVIDER_CONFIG_KEYS.has(key)))
      .map(([key, child]) => [
        key,
        isPersonKey(key, parent) ? renamed(child, book) : walk(child, key, book, ref),
      ]),
  );
}

// `provider_history`: only what a change was, when, and who — never the values before and after.
function providerHistoryOnly(result: unknown): unknown {
  if (result === null || typeof result !== 'object') return result;
  const { changes } = result as { changes?: unknown };
  if (!Array.isArray(changes)) return result;
  return {
    ...(result as Record<string, unknown>),
    changes: changes.map((change: unknown) => {
      const { eventType, at, userId } = (change ?? {}) as Record<string, unknown>;
      return { eventType, at, userId };
    }),
  };
}

// The known subs replaced in every string, longest first so `ada.l` is not cut by `ada`.
function replaceKnownSubs(value: unknown, book: PeopleBook): unknown {
  const subs = book
    .knownSubs()
    .filter((sub) => sub.length >= 3)
    .toSorted((a, b) => b.length - a.length);
  if (subs.length === 0) return value;
  // eslint-disable-next-line security/detect-non-literal-regexp -- the known subs, each escaped.
  const pattern = new RegExp(subs.map((sub) => escapeRegex(sub)).join('|'), 'g');
  const replace = (inner: unknown): unknown => {
    if (typeof inner === 'string') return inner.replace(pattern, (sub) => book.nameOf(sub));
    if (Array.isArray(inner)) return inner.map((item) => replace(item));
    if (inner !== null && typeof inner === 'object') {
      return Object.fromEntries(
        Object.entries(inner as Record<string, unknown>).map(([key, child]) => [
          key,
          replace(child),
        ]),
      );
    }
    return inner;
  };
  return replace(value);
}

// A tool's answer as the model may read it. `book` carries the conversation's names across calls;
// `roomPeople` are subs to replace in free text even before a result names them.
export function redactForModel(
  ref: ToolRef,
  result: unknown,
  book: PeopleBook,
  roomPeople: readonly string[] = [],
): unknown {
  if (result instanceof SessionToolImage) return result;
  for (const sub of roomPeople) book.nameOf(sub);
  const shaped = ref.tool === 'provider_history' ? providerHistoryOnly(result) : result;
  const walked = walk(shaped, null, book, ref);
  const freed = FREE_TEXT_TOOLS.has(ref.tool) ? replaceKnownSubs(walked, book) : walked;
  return scrubSecretsInValue(freed);
}

// What a refusal tells the model: a safe sentence for a code whose message carries what it may not
// see, else the message scrubbed and with the known subs replaced.
const SAFE_MESSAGES: Readonly<Record<string, string>> = {
  PROVIDER_UNREACHABLE:
    'The provider could not be reached, or answered something Rogo could not read. Try again later.',
};

export interface ModelRefusal {
  readonly code: string;
  readonly message: string;
}

export function redactRefusalForModel(refusal: ModelRefusal, book: PeopleBook): ModelRefusal {
  const safe = SAFE_MESSAGES[refusal.code];
  if (safe !== undefined) return { code: refusal.code, message: safe };
  const message = replaceKnownSubs(scrubSecretsInValue(refusal.message), book);
  return { code: refusal.code, message: typeof message === 'string' ? message : refusal.message };
}

// Whether the original message differs from what the model gets: the guard logs it then.
export function refusalWasRewritten(refusal: ModelRefusal): boolean {
  return SAFE_MESSAGES[refusal.code] !== undefined;
}
