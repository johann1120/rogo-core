import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { ROLES, type RoleGrant } from '../../../../shared/core/domain/permission.js';
import { type Grants, GrantView } from '../../../core/ports/Grants.port.js';

const devGrantsFileSchema = z.record(
  z.string().min(1),
  z.array(
    z.strictObject({
      role: z.enum(ROLES),
      place: z.union([
        z.strictObject({ kind: z.literal('everything') }),
        z.strictObject({
          kind: z.enum(['client', 'customer', 'product', 'project']),
          id: z.string().min(1),
        }),
      ]),
    }),
  ),
);

export class DevGrants implements Grants {
  constructor(
    private readonly file: string,
    private readonly fallback: Grants,
  ) {}

  private async grantsOf(sub: string): Promise<readonly RoleGrant[] | null> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the one file ROGO_DEV_GRANTS_FILE names.
    const raw = await readFile(this.file, 'utf8');
    const parsed = devGrantsFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Error(
        `ROGO_DEV_GRANTS_FILE ${this.file} is not { sub: [{ role, place }] }: ${parsed.error.message}`,
      );
    }
    return new Map(Object.entries(parsed.data)).get(sub) ?? null;
  }

  async read(sub: string): Promise<GrantView> {
    const grants = await this.grantsOf(sub);
    return grants === null ? this.fallback.read(sub) : new GrantView(grants);
  }
}
