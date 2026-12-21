import type { ItemRef, TriageDocument, TriageOperation } from './triage-record.js';
import { devItemIdOf, unfinishedOperations } from './triage-record.js';

export function describePlan(document: TriageDocument) {
  const target = (item: ItemRef) => devItemIdOf(document, item) ?? 'the new item';
  const descriptions: {
    [K in TriageOperation['kind']]: (operation: Extract<TriageOperation, { kind: K }>) => string;
  } = {
    create_item: (op) =>
      `Create new top-level item in ${op.groupId} “${op.draft.name}” for ${op.module}, owner ${op.draft.ownerId}`,
    create_subitem: (op) =>
      `Create new item under ${op.parentItemId} “${op.draft.name}” for ${op.module}, owner ${op.draft.ownerId}`,
    set_ticket_text: (op) => `Summary shortened to “${op.name}”. Keep original in Detail.`,
    comment: (op) =>
      `Post ${op.purpose} on ${op.on === 'ticket' ? 'the ticket' : target(op.on)}. ${op.body}`,
    link: (op) =>
      `Link ticket to ${op.devItems.map((item) => target(item)).join(', ')}${op.remove.length > 0 ? ' and unlink ' + op.remove.join(', ') : ''}`,
    set_ticket_fields: (op) =>
      `Fill blank ticket fields (Modules ${op.moduleItemIds.join(', ') || 'unchanged'}, Product ${op.productItemIds?.length ? op.productItemIds.join(', ') : 'unchanged'}, Severity ${op.severity ?? 'unchanged'})`,
    set_status: (op) => `Set Status to ${op.label} if still untriaged`,
    propose: (op) => `Propose ${op.workKind} “${op.title}” in project ${op.projectId}`,
  };
  function line<K extends TriageOperation['kind']>(
    op: Extract<TriageOperation, { kind: K }>,
    registry: Pick<typeof descriptions, K>,
  ) {
    const describe: (value: Extract<TriageOperation, { kind: K }>) => string = registry[op.kind];
    return describe(op);
  }
  return unfinishedOperations(document).map((op) => line(op, descriptions));
}
