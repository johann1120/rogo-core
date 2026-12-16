import { config as loadEnv } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

// Load .env from the workspace root if present (apps/api runs CLI from its
// own dir, but the .env lives at the repo root next to docker-compose.yml).
// In containers DATABASE_URL is set via env_file, so missing .env is fine.
loadEnv({ path: '../../.env' });
// `prisma generate` doesn't need DATABASE_URL — provide a harmless default
// so the build step in the Dockerfile doesn't fail.
process.env['DATABASE_URL'] ??= 'postgresql://placeholder:placeholder@placeholder:5432/placeholder';

// Prisma 7+ moved the connection URL out of schema.prisma into this config
// file. The CLI (migrate, studio, generate) reads from here.
// Runtime PrismaClient still reads DATABASE_URL from process.env directly.

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
