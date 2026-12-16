// Frozen settings in Postgres (_plans/settings-registry/settings-registry.md, 1.3 and Phase 3):
// `change_requests.settings_snapshot`, a JSON object of setting key → value. Written once — the
// write only lands on a row whose column is still NULL, so two racing records cannot both win —
// and read by primary key, uncached: one indexed read per use.

import { Prisma, type PrismaClient } from '@prisma/client';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { FrozenSettings } from '../../../core/domain/settings/frozen.js';
import {
  FrozenSettingsRefusedError,
  type IFrozenSettings,
} from '../../../core/ports/FrozenSettings.port.js';

export class PrismaFrozenSettings implements IFrozenSettings {
  constructor(private readonly prisma: PrismaClient) {}

  async record(changeRequestId: string, values: FrozenSettings): Promise<void> {
    const written = await this.prisma.changeRequest.updateMany({
      where: { id: changeRequestId, settingsSnapshot: { equals: Prisma.DbNull } },
      data: { settingsSnapshot: values as Prisma.InputJsonObject },
    });
    if (written.count === 1) return;
    const row = await this.prisma.changeRequest.findUnique({
      where: { id: changeRequestId },
      select: { id: true },
    });
    throw new FrozenSettingsRefusedError(
      changeRequestId,
      row === null ? 'unknown_change_request' : 'already_recorded',
    );
  }

  async read(changeRequestId: string): Promise<FrozenSettings | null> {
    const row = await this.prisma.changeRequest.findUnique({
      where: { id: changeRequestId },
      select: { settingsSnapshot: true },
    });
    const stored = row?.settingsSnapshot ?? null;
    if (stored === null) return null;
    // Only `record` writes the column, always an object; anything else is a damaged row, and
    // reading it as "no snapshot" would quietly run the change request on the code defaults.
    if (!isRecord(stored)) {
      throw new Error(`change_requests.settings_snapshot of ${changeRequestId} is not an object`);
    }
    return Object.freeze(stored);
  }
}
