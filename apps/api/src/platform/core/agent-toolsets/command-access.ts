import { type AccessView, decisionFor } from '../../../shared/core/domain/access-scope.js';
import type { Permission, Place } from '../../../shared/core/domain/permission.js';
import { getApprovalService } from '../agent-approvals/ApprovalService.js';
import { getSubjectCustomers } from '../ports/SubjectCustomers.port.js';
import { accessOfExecutor, subjectArgument } from './tool-access.js';

export async function executionProject(productId: unknown, projectId: unknown) {
  if (typeof productId !== 'string' || typeof projectId !== 'string') return false;
  const project = await getSubjectCustomers().placeOf('projectId', projectId);
  return project?.productId === productId;
}
export const kinds = new Map([
  ['work_item', 'workItemId'],
  ['change_request', 'changeRequestId'],
  ['target_chat', 'conversationId'],
  ['ask_conversation', 'conversationId'],
  ['description_revision', 'descriptionRevisionId'],
  ['product', 'productId'],
  ['project', 'projectId'],
  ['idea', 'ideaId'],
  ['feature', 'featureId'],
  ['area', 'areaId'],
  ['work_item_proposal', 'workProposalId'],
  ['plan_check', 'planCheckId'],
]);
const aliases = new Map([
  ['crId', 'changeRequestId'],
  ['retroId', 'retrospectiveId'],
  ['revisionId', 'descriptionRevisionId'],
  ['changeRequestIds', 'changeRequestId'],
  ['workItemIds', 'workItemId'],
  ['removeProjectIds', 'projectId'],
]);
export function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Buffer.isBuffer(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function ids(input: unknown): string[] {
  if (Array.isArray(input)) return input.flatMap((item: unknown) => ids(item));
  return typeof input === 'string' ? input.split(',').filter(Boolean) : [];
}
export class Targets {
  readonly refs = new Map<string, Set<string>>();
  readonly customers = new Set<string>();
  add(name: string | undefined, value: unknown) {
    const key = name ?? 'missing';
    const bucket = this.refs.get(key) ?? new Set<string>();
    for (const id of ids(value)) bucket.add(id);
    if (bucket.size > 0) this.refs.set(key, bucket);
  }
  collect(input: unknown, depth = 0): void {
    if (depth > 12) throw new Error('Too many nested targets');
    if (Array.isArray(input)) {
      for (const row of input) this.collect(row, depth + 1);
      return;
    }
    this.collectObject(fields(input), depth);
  }
  private collectObject(obj: Record<string, unknown>, depth: number) {
    if (typeof obj['kind'] === 'string' && kinds.has(obj['kind']))
      this.add(kinds.get(obj['kind']), obj['id']);
    for (const [field, value] of Object.entries(obj)) {
      if (field === 'customerId') {
        for (const id of ids(value)) this.customers.add(id);
        continue;
      }
      const name = aliases.get(field) ?? subjectArgument(field);
      if (name !== 'id' && name !== 'subject' && getSubjectCustomers().resolves(name))
        this.add(name, value);
      if (typeof value === 'object' && value !== null) this.collect(value, depth + 1);
    }
  }
  async check(
    view: AccessView,
    permission: Permission,
    customerWide = false,
  ): Promise<200 | 403 | 404> {
    if (this.customers.size > 1) return 404;
    const places = await this.resolve();
    if (!places) return 404;
    if (customerWide || places.length === 0) {
      const [customerId] = this.customers;
      if (!customerId) return 404;
      places.push({ customerId });
    }
    let denied = false;
    for (const place of places) {
      const result = await decisionFor(view, permission, place);
      if (result === 404) return 404;
      if (result === 403) denied = true;
    }
    return denied ? 403 : 200;
  }
  private async resolve(): Promise<Place[] | null> {
    const places: Place[] = [];
    for (const [name, values] of this.refs) {
      if (!getSubjectCustomers().resolves(name)) return null;
      for (const id of values) {
        const place = await getSubjectCustomers().placeOf(name, id);
        if (!place || (this.customers.size > 0 && !this.customers.has(place.customerId)))
          return null;
        places.push(place);
      }
    }
    return places;
  }
}
export async function approval(view: AccessView, id: unknown, read: boolean) {
  if (typeof id !== 'string') return 404;
  const row = await getApprovalService().get(id);
  if (!row) return 404;
  const executor = accessOfExecutor(row.tool);
  const rule = executor?.access.permission;
  if (!rule) return 403;
  if (row.tool === 'act' && fields(row.args['subject'])['type'] === 'approval') return 403;
  const targets = new Targets();
  if (row.subject.kind === 'customer') targets.customers.add(row.subject.id);
  else targets.add(kinds.get(row.subject.kind), row.subject.id);
  targets.collect(row.args);
  if (row.tool === 'act' && row.args['kind'] === 'decide_finding')
    return targets.check(view, read ? 'work.view' : 'cr.approve');
  const permission =
    typeof rule === 'string'
      ? rule
      : rule.of(await getSubjectCustomers().fact(rule.fact, ids(row.args[rule.arg])[0] ?? ''));
  return targets.check(
    view,
    read ? 'work.view' : permission,
    executor.access.customerWide ?? executor.access.customerWideWhen?.(row.args),
  );
}
export async function action(view: AccessView, input: Record<string, unknown>, read: boolean) {
  const subject = read ? input : fields(input['subject']);
  const type = subject['type'];
  const id = subject['id'];
  if (typeof type !== 'string' || typeof id !== 'string') return 404;
  if (type === 'approval') return approval(view, id, read);
  const targets = new Targets();
  targets.add('subject', type + ':' + id);
  targets.collect(input['args']);
  let permission: Permission = 'cr.process';
  if (type === 'ask') permission = 'cr.answer';
  if (type === 'work_item' || type === 'intake') permission = 'work.edit';
  if (
    type === 'intake' &&
    input['kind'] === 'approve' &&
    (await getSubjectCustomers().fact('intake.kind', id)) !== 'epic'
  )
    permission = 'cr.process';
  if (
    type === 'ticket' ||
    input['kind'] === 'override_review' ||
    input['kind'] === 'decide_finding'
  )
    permission = 'cr.approve';
  return targets.check(view, read ? 'work.view' : permission);
}
