// A repository a tool call names, to its customer (_plans/mvp-rework/12-authorize-by-permissions.md,
// B2). Registered on `SubjectCustomers` from the composition root.

import { getOrgDirectory } from './ports/OrgDirectory.port.js';

export function organizationSubjectResolvers() {
  return {
    repositoryId: (repositoryId: string) => getOrgDirectory().placeOf('repository', repositoryId),
  };
}
