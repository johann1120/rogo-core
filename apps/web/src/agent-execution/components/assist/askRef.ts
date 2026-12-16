// An Ask's start and its conversation's ref (_plans/intake-reruns-and-ask-about-intake.md, 4.7 and
// 4.8): which kind it starts from and about which subject, and the title its window goes by —
// "Ask about CR-12", read off the ref without a read. A conversation opened as the CR assistant
// before the Ask framework names its CR only (`{ changeRequestId, changeRequestNumber }`): it is a
// `cr` start. Not a client module: the opener's server page names its `<title>` with it.

import { ASK_KINDS, type AskKind } from '@rogo/api-schemas';

export { ASK_KINDS, type AskKind } from '@rogo/api-schemas';

// What an Ask is opened by (`POST /api/assist`).
export interface AskStart {
  readonly kind: AskKind;
  readonly subjectId?: string;
  // Plain Ask with several customers: the one the person picked.
  readonly customerId?: string;
  readonly firstAsk?: string;
}

export interface AskRef {
  readonly kind: AskKind;
  readonly subjectId: string | null;
  readonly title: string | null;
}

export function isAskKind(value: unknown): value is AskKind {
  return typeof value === 'string' && (ASK_KINDS as readonly string[]).includes(value);
}

export function askRefOf(ref: unknown): AskRef | null {
  if (ref === null || typeof ref !== 'object') return null;
  const fields = ref as Record<string, unknown>;
  const title = typeof fields['title'] === 'string' ? fields['title'] : null;
  if (isAskKind(fields['kind'])) {
    const subjectId = fields['subjectId'];
    return {
      kind: fields['kind'],
      subjectId: typeof subjectId === 'string' ? subjectId : null,
      title,
    };
  }
  // A CR assistant's ref from before the Ask framework.
  const { changeRequestId, changeRequestNumber } = fields;
  if (typeof changeRequestId !== 'string') return null;
  return {
    kind: 'cr',
    subjectId: changeRequestId,
    title:
      title ??
      (typeof changeRequestNumber === 'number'
        ? `Ask about CR-${String(changeRequestNumber)}`
        : null),
  };
}

// What a kind's Ask is called before its subject's title is known.
const KIND_TITLES = new Map<AskKind, string>([
  ['ask', 'Ask'],
  ['cr', 'Ask about this CR'],
  ['intake', 'Ask about this intake'],
  ['work_item', 'Ask about this work item'],
]);

export function askKindTitle(kind: AskKind): string {
  return KIND_TITLES.get(kind) ?? 'Ask';
}

// The window's and the dialog's title: the ref's, else the kind's.
export function askTitle(ref: AskRef | null): string {
  if (ref === null) return 'Ask';
  return ref.title ?? askKindTitle(ref.kind);
}

// The route that opens (or finds again) the person's Ask on a start, in its own window; plain Ask's
// picked customer as `?customerId=`.
export function askOpenerPath(start: Pick<AskStart, 'kind' | 'subjectId' | 'customerId'>): string {
  const subject = start.subjectId === undefined ? '' : `/${encodeURIComponent(start.subjectId)}`;
  const customer =
    start.customerId === undefined ? '' : `?customerId=${encodeURIComponent(start.customerId)}`;
  return `/conversations/assist/${start.kind}${subject}${customer}`;
}

// The start's own name, for the window opened before it has a conversation and for its channel:
// plain Ask is one per customer, so its picked customer is in it.
export function askStartName(start: Pick<AskStart, 'kind' | 'subjectId' | 'customerId'>): string {
  const subject = start.subjectId === undefined ? '' : `-${start.subjectId}`;
  const customer = start.customerId === undefined ? '' : `-${start.customerId}`;
  return `rogo-assist-${start.kind}${subject}${customer}`;
}
