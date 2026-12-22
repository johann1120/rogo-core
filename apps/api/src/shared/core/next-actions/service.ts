// NextActionsService (_docs/features/next-actions.md): the one answer to "what can be done with
// this now, and what does each choice cost", and the one way to do it. Wiring only: it reads the
// subject, asks its policy, catalog and consequences for the offers; and for an act it reads the
// subject again, runs the guards (version, offered, caller, the subject's own), sends through the
// kind's executor and writes the one audit line. A refusal is a value carrying the current offers,
// never thrown.

import { randomUUID } from 'node:crypto';

import type { ActRequest, ActResult, NextActionsView, SubjectRef } from '@rogo/api-schemas';
import type { Viewer } from '../domain/access-scope.js';
import type { ActionAuditContext } from '../domain/action-audit.js';
import { firstRefusal, offeredGuard, personOnlyGuard, versionGuard } from './guards.js';
import { buildOffers, offeredKinds } from './offers.js';
import {
  type ActionAudit,
  type ActionGuard,
  type CatalogEntry,
  kindOf,
  type NextActionCaller,
  type Refusal,
  type SubjectOwner,
  type SubjectRegistration,
  type SubjectSnapshot,
} from './ports.js';
import type { NextActionsRegistry } from './registry.js';

// What the head guards are handed for a kind with no entry: they never read it.
const NO_ENTRY: CatalogEntry<unknown> = {
  mode: 'command',
  label: () => '',
  meaning: () => '',
};

export interface ActOptions {
  viewer: Viewer;
  // The durable execution an act runs under (the act tool's); a new one when absent.
  executionId?: string;
  audit?: ActionAuditContext;
}

export class NextActionsService {
  constructor(
    private readonly registry: NextActionsRegistry,
    private readonly audit: ActionAudit,
  ) {}

  async offers(ref: SubjectRef): Promise<NextActionsView> {
    const registration = this.registry.get(ref.type);
    if (registration === null) return { subject: null, offers: [] };
    const snapshot = await registration.reader.read(ref.id);
    if (snapshot === null) return { subject: null, offers: [] };
    return {
      subject: { ...ref, version: snapshot.version },
      offers: buildOffers(registration, ref.id, snapshot),
    };
  }

  // The offers of a subject read already (the Dispatcher's report holds its findings): built as
  // `offers` builds them, from the state given, without reading it again.
  offersFrom<S>(ref: SubjectRef, snapshot: SubjectSnapshot<S>): NextActionsView {
    const registration = this.registry.get(ref.type) as SubjectRegistration<S> | null;
    if (registration === null) return { subject: null, offers: [] };
    return {
      subject: { ...ref, version: snapshot.version },
      offers: buildOffers(registration, ref.id, snapshot),
    };
  }

  // Whose the subject is (the change request a park, ticket or ask belongs to), as its
  // registration names it; empty for a type nobody registered.
  async ownerOf(ref: SubjectRef): Promise<SubjectOwner> {
    return (await this.registry.get(ref.type)?.auditSubject?.(ref.id)) ?? {};
  }
  personOnly(ref: SubjectRef, kind: string): boolean {
    const registration = this.registry.get(ref.type);
    return registration !== null && kindOf(registration.catalog, kind)?.personOnly === true;
  }

  // Whether an execution of a kind already took effect on the subject (recovery of an approved act
  // cut off before it answered); `not_done` when the kind's executor cannot say.
  async effectOf(ref: SubjectRef, kind: string, executionId: string): Promise<'done' | 'not_done'> {
    const registration = this.registry.get(ref.type);
    const executor = registration === null ? undefined : kindOf(registration.executors, kind);
    return (await executor?.effectOf?.({ id: ref.id, executionId })) ?? 'not_done';
  }

  async act(
    request: ActRequest,
    caller: NextActionCaller,
    options: ActOptions,
  ): Promise<ActResult> {
    const { subject, kind } = request;
    const registration = this.registry.get(subject.type) as SubjectRegistration<unknown> | null;
    const entry = {
      subject,
      kind,
      caller,
      auditSubject: (await registration?.auditSubject?.(subject.id)) ?? {},
      ...(options.audit ? { audit: options.audit } : {}),
    };
    const refuse = async (refusal: Refusal): Promise<ActResult> => {
      this.audit.refused({ ...entry, ...refusal });
      const now = await this.offers(subject);
      return { status: 'refused', ...refusal, offers: now.offers };
    };
    if (registration === null)
      return refuse({ code: 'gone', reason: `Nothing of type ${subject.type} is registered.` });
    const snapshot = await registration.reader.read(subject.id);
    if (snapshot === null) return refuse({ code: 'gone', reason: 'It waits on nothing now.' });
    const offered = offeredKinds(registration, snapshot.state);
    const catalogEntry = kindOf(registration.catalog, kind);
    const executor = kindOf(registration.executors, kind);
    const fence = versionGuard(snapshot.version);
    const offeredNow = offeredGuard(offered);
    // Version first, then offered: an unoffered or undeclared kind never reaches its entry.
    const head =
      fence({ subject, snapshot, kind, entry: catalogEntry ?? NO_ENTRY, caller }) ??
      offeredNow({ subject, snapshot, kind, entry: catalogEntry ?? NO_ENTRY, caller });
    if (head !== null) return refuse(head);
    // Offered now, so declared, so it has a catalog entry and an executor (the registry checked).
    if (catalogEntry === undefined || executor === undefined)
      return refuse({ code: 'not_offered', reason: `${kind} is not offered now.` });
    const rules: ActionGuard<unknown>[] = [personOnlyGuard, ...(registration.guards ?? [])];
    const rule = firstRefusal(rules, { subject, snapshot, kind, entry: catalogEntry, caller });
    if (rule !== null) return refuse(rule);
    if (catalogEntry.mode === 'navigate')
      return this.done(entry, 'Open it.', { href: catalogEntry.href(snapshot.state, subject.id) });
    const args = parseArgs(catalogEntry.args?.schema, request.args);
    if ('refusal' in args) return refuse(args.refusal);
    const outcome = await executor.execute({
      id: subject.id,
      snapshot,
      args: args.value,
      caller,
      viewer: options.viewer,
      reason: request.reason ?? null,
      executionId: options.executionId ?? randomUUID(),
      ...(options.audit ? { audit: options.audit } : {}),
    });
    if (outcome.status === 'refused') return refuse({ code: outcome.code, reason: outcome.reason });
    return this.done(entry, outcome.says, outcome.output ?? null);
  }

  private done(
    entry: Parameters<ActionAudit['acted']>[0],
    says: string,
    output: unknown,
  ): ActResult {
    this.audit.acted(entry);
    return { status: 'done', says, output };
  }
}

function parseArgs(
  schema: { safeParse(value: unknown): { success: boolean; data?: unknown } } | undefined,
  args: Record<string, unknown> | undefined,
): { value: Record<string, unknown> } | { refusal: Refusal } {
  if (schema === undefined) return { value: {} };
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    return { refusal: { code: 'invalid_args', reason: 'Its input does not read; fill the form.' } };
  return { value: parsed.data as Record<string, unknown> };
}

// The one instance, set at boot (`infrastructure/wiring.ts`).
let impl: NextActionsService | undefined;
export function registerNextActions(value: NextActionsService): void {
  impl = value;
}
export function getNextActions(): NextActionsService {
  if (impl === undefined) throw new Error('NextActionsService not wired.');
  return impl;
}
export function resetNextActions(): void {
  impl = undefined;
}
