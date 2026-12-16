import type { CollisionRule } from './types.js';
export const workflowVersionCollision: CollisionRule = Object.freeze({
  id: 'both-workflow-version-bumps',
  version: '1',
  condition: 'Both parties contain a complete workflow_version fact.',
  description:
    'Both change requests increasing WORKFLOW_VERSION impose collision degree 5; an unrelated file edit is not a version bump.',
  evaluate({ left, right }: Parameters<CollisionRule['evaluate']>[0]) {
    return left.facts.some((fact) => fact.kind === 'workflow_version') &&
      right.facts.some((fact) => fact.kind === 'workflow_version')
      ? 'Both change requests bump WORKFLOW_VERSION.'
      : null;
  },
});
export const databaseIdentityCollision: CollisionRule = Object.freeze({
  id: 'shared-database-identity',
  version: '1',
  condition: 'A complete database identity key is present on both parties.',
  description:
    'Changing the same database model/table imposes collision degree 5. Distinct model/table appends and references to a common table do not prove a collision.',
  evaluate({ left, right }: Parameters<CollisionRule['evaluate']>[0]) {
    const keys = new Set(
      right.facts.filter((fact) => fact.kind === 'database').map((fact) => fact.key),
    );
    const shared = left.facts.find((fact) => fact.kind === 'database' && keys.has(fact.key));
    return shared === undefined ? null : `Both change the same ${shared.key}.`;
  },
});
