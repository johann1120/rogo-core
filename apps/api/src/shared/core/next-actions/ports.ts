// The next-actions ports (_docs/features/next-actions.md): what a subject supplies, one small part
// each. A subject — a change request's park, a ticket, an ask, an intake, a work item, a Dispatcher
// finding, an agent approval — is registered once (`registry.ts`) from the composition root; the
// core never imports a domain.
//
// Pure parts (`OfferPolicy`, `ActionCatalog`, `ConsequenceReader`, `ActionGuard`) read only the
// state the reader returned. The reader reads everything they need (a redo preview's drops
// included), so the same state always gives the same offers.

import type {
  ActionConsequence,
  ActRefusalCode,
  OfferedSubject,
  SubjectRef,
} from '@rogo/api-schemas';
import type { ZodType } from 'zod';
import type { Viewer } from '../domain/access-scope.js';
import type { ActionAuditContext } from '../domain/action-audit.js';

// Who acts. A person through a route, a System through a tool, or a person through a model —
// recorded by `by` (`actorId`'s form: a subject, `system:<id>`, `via:…`).
export interface NextActionCaller {
  kind: 'person' | 'system' | 'person_via_model';
  by: string;
}

// A subject as it was read: its state, and the version an act must match.
export interface SubjectSnapshot<S> {
  readonly state: S;
  readonly version: string;
}

// Reads one subject now; null when there is no such subject or it waits on nothing.
export interface SubjectReader<S> {
  read(id: string): Promise<SubjectSnapshot<S> | null>;
}

// What the subject allows now: a subset of its static `kinds`, in the subject's own order. Pure
// and total over the subject's states.
export type OfferPolicy<S> = (state: S) => readonly string[];

// How one kind is worded and shown. Labels may depend on the subject's state (a `not_converging`
// park's `resume` is "Revise again").
interface CatalogEntryBase<S> {
  label(state: S): string;
  meaning(state: S): string;
  // Refused for a System caller: a person-only action (carry on, approve an approval).
  personOnly?: boolean;
}

export interface CommandEntry<S> extends CatalogEntryBase<S> {
  mode: 'command';
  // An offer that needs input: the web form registered for it, what it starts with, and the
  // schema `act` parses the input against.
  args?: {
    form: string;
    schema: ZodType<Record<string, unknown>>;
    initial(state: S): Record<string, unknown>;
  };
  confirm?(state: S): string | null;
}

export interface NavigateEntry<S> extends CatalogEntryBase<S> {
  mode: 'navigate';
  href(state: S, id: string): string;
  external?: boolean;
}

export type CatalogEntry<S> = CommandEntry<S> | NavigateEntry<S>;
export type ActionCatalog<S> = Readonly<Record<string, CatalogEntry<S>>>;

// What one kind keeps and drops, from the state alone.
export type ConsequenceReader<S> = (state: S, kind: string) => ActionConsequence;

export interface Refusal {
  code: ActRefusalCode;
  reason: string;
}

export interface GuardInput<S> {
  subject: OfferedSubject;
  snapshot: SubjectSnapshot<S>;
  kind: string;
  entry: CatalogEntry<S>;
  caller: NextActionCaller;
}

// One rule; a refusal, or null to let it through. Pure.
export type ActionGuard<S> = (input: GuardInput<S>) => Refusal | null;

export interface ExecuteInput<S> {
  id: string;
  // The snapshot the act was checked on; its version is carried to the mutation boundary, so a
  // change between the guard and the executor is refused there.
  snapshot: SubjectSnapshot<S>;
  args: Record<string, unknown>;
  caller: NextActionCaller;
  viewer: Viewer;
  reason: string | null;
  // The durable execution an act runs under: a repeat with the same id is the same act.
  executionId: string;
  audit?: ActionAuditContext;
}

export type ExecuteOutcome =
  | { status: 'done'; says: string; output?: unknown }
  | { status: 'refused'; code: 'stale' | 'rule' | 'refused_by_domain'; reason: string };

// Sends one kind through the domain operation its route calls. Never throws for a refusal.
// `effectOf`: whether an execution already took effect (an approved act cut off before it
// answered, recovered by the act tool's mechanism); absent, never known (`not_done`).
export interface ActionExecutor<S> {
  execute(input: ExecuteInput<S>): Promise<ExecuteOutcome>;
  effectOf?(input: { id: string; executionId: string }): Promise<'done' | 'not_done'>;
}

// One registered subject type.
export interface SubjectRegistration<S> {
  type: string;
  // Every kind it can ever offer; each has a catalog entry and an executor.
  kinds: readonly string[];
  reader: SubjectReader<S>;
  policy: OfferPolicy<S>;
  catalog: ActionCatalog<S>;
  consequence: ConsequenceReader<S>;
  executors: Readonly<Record<string, ActionExecutor<S>>>;
  // The subject's own rules, after the core's.
  guards?: readonly ActionGuard<S>[];
  // What the audit line's subject names, so the subject's own reads find it (a change request's
  // subjects name the change request); none when absent.
  auditSubject?(id: string): SubjectOwner | Promise<SubjectOwner>;
}

// The one line an act writes (`next_action.acted` / `next_action.refused`).
export interface NextActionAuditEntry {
  subject: OfferedSubject;
  kind: string;
  caller: NextActionCaller;
  audit?: ActionAuditContext;
  auditSubject: SubjectOwner;
}

// Whose a subject is: the change request it belongs to, else the work item (an intake's, a work
// item's own). What an agent's act is filed against, and whose customer guards it.
export interface SubjectOwner {
  changeRequestId?: string;
  workItemId?: string;
}

export interface ActionAudit {
  acted(entry: NextActionAuditEntry): void;
  refused(entry: NextActionAuditEntry & Refusal): void;
}

// The subject's ref, for a caller that has an offered subject.
export function refOf(subject: OfferedSubject): SubjectRef {
  return { type: subject.type, id: subject.id };
}

// One kind's entry of a subject's catalog or executors, never an inherited key.
export function kindOf<T>(byKind: Readonly<Record<string, T>>, kind: string): T | undefined {
  return new Map(Object.entries(byKind)).get(kind);
}
