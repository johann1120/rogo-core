// Rogo user ↔ unix account mapping, from the operator's side.
//
// The other half of scripts/dev-account.sh: that one creates the unix account
// on the box, this one records which Rogo user it belongs to. Both are needed
// — the deep-link builder returns null without the mapping, on purpose, since
// a guessed account would send a developer into someone else's home directory.
//
//   pnpm dev:account list
//   pnpm dev:account map <rogoUserId> <unixAccount>
//   pnpm dev:account unmap <rogoUserId>
//
// `rogoUserId` is the opaque subject Rogo knows the user by (`req.auth.sub`);
// with AUTH_BYPASS on locally that is `dev-bypass-user`.
// _plans/vscode-remote-sessions.md Phase 3.

import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { PrismaDevUnixAccountService } from '../src/agent-execution/infrastructure/data/prisma/PrismaDevUnixAccountService.js';

const USAGE = `usage:
  pnpm dev:account list
  pnpm dev:account map <rogoUserId> <unixAccount>
  pnpm dev:account unmap <rogoUserId>`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const prisma = new PrismaClient();
  const service = new PrismaDevUnixAccountService(prisma);

  try {
    switch (command) {
      case 'list': {
        const rows = await service.list();
        if (rows.length === 0) {
          console.log('no mappings — nobody gets an "Open in VS Code" link yet');
          break;
        }
        for (const r of rows) console.log(`${r.unixAccount}\t${r.userId}`);
        break;
      }
      case 'map': {
        const [userId, unixAccount] = rest;
        if (userId === undefined || unixAccount === undefined) throw new Error(USAGE);
        const row = await service.set(userId, unixAccount);
        console.log(`✓ ${row.userId} → ${row.unixAccount}`);
        break;
      }
      case 'unmap': {
        const [userId] = rest;
        if (userId === undefined) throw new Error(USAGE);
        await service.remove(userId);
        console.log(`✓ unmapped ${userId}`);
        break;
      }
      default: {
        throw new Error(USAGE);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

await main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
