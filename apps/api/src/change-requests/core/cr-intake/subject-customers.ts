// An intake a tool call names, to its customer, and its kind — what decides whether approving it
// starts a change request (_plans/mvp-rework/12-authorize-by-permissions.md, B2; `intake_approve`'s
// permission). Registered on `SubjectCustomers` from the composition root, which is the only edge
// into cr-intake.

import { getIntakeStore } from './ports/IntakeStore.port.js';

interface IntakePlaces<P extends { customerId: string }> {
  placeOf(argName: string, id: string): Promise<P | null>;
}

export function intakeSubjectResolvers<P extends { customerId: string }>(
  places: () => IntakePlaces<P>,
) {
  return {
    intakeId: async (intakeId: string) => {
      const intake = await getIntakeStore().get(intakeId);
      if (!intake?.customerId) return null;
      const place = await places().placeOf('workItemId', intake.workItemId);
      return place?.customerId === intake.customerId ? place : { customerId: intake.customerId };
    },
  };
}

export async function intakeKindOf(intakeId: string): Promise<string | null> {
  const intake = await getIntakeStore().get(intakeId);
  return intake?.kind ?? null;
}
