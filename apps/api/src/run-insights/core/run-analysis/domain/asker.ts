// Who asks the Run Analysis Service (_plans/cr-retro/run-analysis-service.md, 5.2), and what
// they may read across runs: a person, a System or a pipeline step reads its own customer's runs
// only; the audit service and the operator read every customer's (operator decision,
// 2026-10-04). A service that carries a customer reads that customer's only: the retrospective
// service asks for the CR's customer, whose people and bots read the answer
// (_plans/cr-retro/run-retrospective-service.md, 2.2).

export type Asker =
  | { kind: 'person'; sub: string; customerId: string }
  | { kind: 'system'; systemId: string; customerId: string }
  | { kind: 'step'; activityRecordId: string; customerId: string }
  | { kind: 'service'; name: string; customerId?: string }
  | { kind: 'operator'; sub: string };

// The one customer whose runs the asker may read; null for an asker that crosses customers.
export function customerScopeOf(asker: Asker): string | null {
  if (asker.kind === 'operator') return null;
  return asker.customerId ?? null;
}

// The asker as one id string, as the base conversation's row keeps its opener
// (_plans/mvp-rework/03-move-chats-onto-base.md, 1.0): a person's or the operator's `sub`, a
// System's `system:<id>` (as `actorId` spells it), a step's and a service's in the same shape.
export function askerId(asker: Asker): string {
  switch (asker.kind) {
    case 'person':
    case 'operator': {
      return asker.sub;
    }
    case 'system': {
      return `system:${asker.systemId}`;
    }
    case 'step': {
      return `step:${asker.activityRecordId}`;
    }
    case 'service': {
      return `service:${asker.name}`;
    }
  }
}
