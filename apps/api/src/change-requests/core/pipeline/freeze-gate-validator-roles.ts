import type { CrGateValidatorRole } from '@rogo/api-schemas';
import { activityTypeDefinition } from '../activities/activity-types.js';
import type { WorkflowDefinitionRow } from '../domain/workflow.js';

export function freezeGateValidatorRoles(definition: WorkflowDefinitionRow): WorkflowDefinitionRow {
  return {
    ...definition,
    steps: definition.steps.map((step) => {
      if (step.kind !== 'gate_cycle') return step;
      const roles: Record<string, CrGateValidatorRole> = {};
      const declared = new Set(step.config.validatorActivityTypes);
      if (
        Object.values(step.config.validatorsByLevel ?? {}).some((types: string[]) =>
          types.some((type) => !declared.has(type)),
        )
      )
        throw new Error('gate level selects an undeclared validator');
      if (Object.keys(step.config.validatorRoles ?? {}).some((type) => !declared.has(type)))
        throw new Error('gate declares the purpose of an undeclared validator');
      for (const type of step.config.validatorActivityTypes) {
        const activity = activityTypeDefinition(type);
        let role: CrGateValidatorRole;
        if (activity?.role === 'reviewer') role = 'reviewer';
        else if (activity?.role === 'verifier' && activity.mode === 'system')
          role = type === 'local_verification' ? 'local_check' : 'other_check';
        else
          throw new Error(
            `gate validator ${type} has no declared reviewer or system-check purpose`,
          );
        const declaredRole = Object.getOwnPropertyDescriptor(step.config.validatorRoles ?? {}, type)
          ?.value as unknown;
        if (declaredRole !== undefined && declaredRole !== role)
          throw new Error(`gate validator ${type} role differs from its activity declaration`);
        Reflect.set(roles, type, role);
      }
      return { ...step, config: { ...step.config, validatorRoles: roles } };
    }),
  };
}
