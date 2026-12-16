import type { CrGateValidatorRole } from '@rogo/api-schemas';

// Synthetic fixture identities are explicitly reviewers. Only these named system checks and
// each case's explicitly supplied other checks depart from that fixture declaration.
export function fixtureValidatorRoles(
  types: readonly string[],
  otherChecks: readonly string[] = [],
): Record<string, CrGateValidatorRole> {
  return Object.fromEntries(
    types.map((type) => {
      let role: CrGateValidatorRole = 'reviewer';
      if (type === 'local_verification') role = 'local_check';
      else if (type === 'remote_ci' || otherChecks.includes(type)) role = 'other_check';
      return [type, role];
    }),
  );
}
