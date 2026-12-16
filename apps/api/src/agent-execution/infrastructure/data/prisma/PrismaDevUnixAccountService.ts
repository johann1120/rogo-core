import type { PrismaClient } from '@prisma/client';

import type {
  DevUnixAccountRow,
  IDevUnixAccountService,
} from '../../../core/ports/DevUnixAccountService.port.js';

// A unix account name reaches git as a path segment, a branch name and a URI
// authority. Validated here as well as in SimpleGitService, because this is
// where an operator's typo enters the system.
const UNIX_ACCOUNT_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

export class PrismaDevUnixAccountService implements IDevUnixAccountService {
  constructor(private readonly prisma: PrismaClient) {}

  async findByUserId(userId: string): Promise<DevUnixAccountRow | null> {
    const row = await this.prisma.devUnixAccount.findUnique({ where: { userId } });
    return row === null ? null : { userId: row.userId, unixAccount: row.unixAccount };
  }

  async set(userId: string, unixAccount: string): Promise<DevUnixAccountRow> {
    if (!UNIX_ACCOUNT_RE.test(unixAccount)) {
      throw new Error(`invalid unix account "${unixAccount}" — expected [a-z_][a-z0-9_-]{0,31}`);
    }
    const row = await this.prisma.devUnixAccount.upsert({
      where: { userId },
      create: { userId, unixAccount },
      update: { unixAccount },
    });
    return { userId: row.userId, unixAccount: row.unixAccount };
  }

  async remove(userId: string): Promise<void> {
    await this.prisma.devUnixAccount.deleteMany({ where: { userId } });
  }

  async list(): Promise<DevUnixAccountRow[]> {
    const rows = await this.prisma.devUnixAccount.findMany({ orderBy: { unixAccount: 'asc' } });
    return rows.map((r) => ({ userId: r.userId, unixAccount: r.unixAccount }));
  }
}
