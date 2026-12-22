// The Ask framework's starting points (_plans/intake-reruns-and-ask-about-intake.md, Phase 4, 4.1
// and 4.2): every Ask — plain "Ask", "Ask about this CR", "Ask about this intake" — is one
// conversation of the `assist` purpose, and what differs between them is data, never code. An Ask
// is opened by its START (`AskStart`: which kind, which subject, the person's first question), and
// a kind is one entry of the registry (`AskStartKind`): its customer, its name, its prompt lines
// and its code — nothing else. No kind has a service, a route, a purpose, an activity, a page or a
// tool list of its own; `AskService` is the one open / reuse / reopen path for all of them.
//
// A new kind is one `AskStartKind` beside the feature it is about (`change-requests/core/
// assist-starts/cr.ts` is the first), handed to `new AskStarts([...])` in the composition root, and
// a button (`AskButton kind=… subjectId=…`) on the web. Agent-execution never imports a kind.

// The kinds an Ask can start from. `ask` is plain Ask (no subject); `cr` a change request; `intake`
// a work item's intake; `work_item` a work item. The wire's enum (`POST /api/assist`) is this list.
import { ASK_KINDS, type AskKind } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import type { WorkspaceNeed } from '../ports/ConversationWorkspaces.port.js';

export { ASK_KINDS, type AskKind } from '@rogo/api-schemas';

// What an Ask is opened by: the parameters, and only those.
export interface AskStart {
  readonly kind: AskKind;
  // The subject's id: a CR's, an intake's, a work item's; absent for plain Ask.
  readonly subjectId?: string;
  // Plain Ask with several accessible customers: the one the opener picked (decision 3). A kind
  // with a subject reads its customer off the subject and never this.
  readonly customerId?: string;
  // The person's first question, delivered as their first message (echoed by the base, as every
  // message is) once the conversation is open.
  readonly firstAsk?: string;
  readonly siteProductId?: string;
}

// What a kind says of its subject, read at every open and re-open; null from `subjectOf`: no
// such subject (NOT_FOUND).
export interface AskSubject {
  // How a list or a log names it: "CR-12 Fix login", "B-20 intake 1", "Ask".
  readonly name: string;
  // The window's and the dialog's title: "Ask about CR-12".
  readonly title: string;
  // The kind's own lines at the head of the system prompt: what the subject is.
  readonly promptLines: string;
  // The line said only when its code is mounted (the checkout and what to read it with).
  readonly codeLine?: string;
  // The session's opening prompt: what to read first, then wait.
  readonly intro: string;
  // More display identity kept on the conversation's ref, so a window names it without a read
  // (the CR's `changeRequestId` and `changeRequestNumber`).
  readonly ref?: Readonly<Record<string, string | number>>;
}

export interface AskStartKind {
  readonly kind: AskKind;
  // Whether a start of this kind names a subject (`subjectId` required).
  readonly hasSubject: boolean;
  readonly subjectArg?: string;
  // The conversation's `type`, which its access rules read (`change_request`, `intake`,
  // `work_item`, `ask`).
  readonly type: string;
  // Who may read and join it (open and write are the purpose's `work.edit` for every kind).
  readonly read: Permission;
  // The customer it runs under; null: no such subject (NOT_FOUND). A kind with no subject may
  // throw `AskRefusedError` (`NO_CUSTOMER`) when the person has none to run under.
  customerOf(start: AskStart, by: string, viewer: Viewer): Promise<string | null>;
  subjectOf(subjectId: string | undefined, viewer: Viewer): Promise<AskSubject | null>;
  // The code its session reads, while it is the conversation's customer's; `[]` for none.
  codeOf(
    subjectId: string | undefined,
    customerId: string,
    viewer: Viewer,
  ): Promise<WorkspaceNeed[]>;
  // The repository whose session settings cap its turns (the CR's), else the customer's.
  capRepositoryOf?(subjectId: string | undefined): Promise<string | null>;
  // The ids its log lines carry (a CR's `changeRequestId`, an intake's `intakeId`).
  runIdsOf?(subjectId: string | undefined): {
    changeRequestId?: string;
    workItemId?: string;
    intakeId?: string;
  };
}

// The registry: one entry per kind, filled in the composition root.
export class AskStarts {
  private readonly byKind = new Map<AskKind, AskStartKind>();

  constructor(kinds: readonly AskStartKind[] = []) {
    for (const kind of kinds) this.add(kind);
  }

  add(kind: AskStartKind): this {
    if (this.byKind.has(kind.kind)) throw new Error(`Ask start ${kind.kind} is already registered`);
    this.byKind.set(kind.kind, kind);
    return this;
  }

  get(kind: string): AskStartKind | undefined {
    return this.byKind.get(kind as AskKind);
  }

  // The kind whose conversations have this `type` (an access rule reads only the scope's type).
  byType(type: string | null): AskStartKind | undefined {
    return [...this.byKind.values()].find((kind) => kind.type === type);
  }

  kinds(): readonly AskKind[] {
    return [...this.byKind.keys()];
  }
}

// What an `assist` conversation's ref holds: the start's kind and subject (what `findOpen` matches
// on), the subject's name and title, and the kind's own display fields.
export interface AskRef {
  readonly kind: AskKind;
  readonly subjectId?: string;
  readonly name?: string;
  readonly title?: string;
  readonly [field: string]: unknown;
}

function isAskKind(value: unknown): value is AskKind {
  return typeof value === 'string' && (ASK_KINDS as readonly string[]).includes(value);
}

// A row's ref read as an Ask's. A row written before the Ask framework names its CR only
// (`{ changeRequestId, changeRequestNumber }`): that is a `cr` start.
export function askRefOf(ref: unknown): AskRef | null {
  if (ref === null || typeof ref !== 'object') return null;
  const fields = ref as Record<string, unknown>;
  if (isAskKind(fields['kind'])) {
    const subjectId = fields['subjectId'];
    return {
      ...fields,
      kind: fields['kind'],
      ...(typeof subjectId === 'string' && { subjectId }),
    };
  }
  const changeRequestId = fields['changeRequestId'];
  if (typeof changeRequestId === 'string') {
    return { ...fields, kind: 'cr', subjectId: changeRequestId };
  }
  return null;
}
