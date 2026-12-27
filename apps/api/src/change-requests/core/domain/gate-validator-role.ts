import type { CrGateValidatorRole } from '@rogo/api-schemas';
import type { GateCycleStepConfig } from './workflow.js';

// Compatibility for already recorded built-in definitions, whose contracts predate role
// metadata. New definitions freeze the activity declaration. Unknown custom identities must
// declare their purpose; their spelling never establishes it.
const recordedBuiltInRoles = new Map<string, CrGateValidatorRole>([
  ['local_verification', 'local_check'],
  ['remote_ci', 'other_check'],
  ...[
    'design_review_l1',
    'design_review_l2',
    'design_review_l3',
    'detailed_design_review_l1',
    'detailed_design_review_l2',
    'detailed_design_review_l3',
    'plan_review_l1',
    'plan_review_l2',
    'plan_review_l3',
    'code_review_l1',
    'code_review_l2',
    'code_review_l3',
    'cr_reviewer',
    'integration_review',
    'design_review_security',
    'design_review_ops',
    'design_review_cost',
  ].map((type): [string, CrGateValidatorRole] => [type, 'reviewer']),
]);

export function validatorRoleOf(
  config: Pick<GateCycleStepConfig, 'validatorRoles'>,
  activityType: string,
): CrGateValidatorRole {
  const declared = Object.getOwnPropertyDescriptor(config.validatorRoles ?? {}, activityType)
    ?.value as CrGateValidatorRole | undefined;
  const role = declared ?? recordedBuiltInRoles.get(activityType);
  if (role !== 'reviewer' && role !== 'local_check' && role !== 'other_check')
    throw new Error(`gate validator ${activityType} has no frozen declared role`);
  if (role === 'local_check' && activityType !== 'local_verification')
    throw new Error(`gate validator ${activityType} is not local_verification`);
  const builtIn = recordedBuiltInRoles.get(activityType);
  if (builtIn !== undefined && role !== builtIn)
    throw new Error(`gate validator ${activityType} role differs from its recorded contract`);
  return role;
}

export function isGateCheck(
  config: Pick<GateCycleStepConfig, 'validatorRoles'>,
  activityType: string,
): boolean {
  return validatorRoleOf(config, activityType) !== 'reviewer';
}
