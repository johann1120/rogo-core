import { describe, it } from 'node:test';
import base from '@rogo/eslint-config/base';
import { RuleTester } from 'eslint';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
const tsParser = base.find((entry) => entry.languageOptions?.parser)?.languageOptions?.parser;

import rule from './database-through-runtime.js';

const file = '/repo/apps/api/src/platform/infrastructure/data/reader.ts';
new RuleTester({
  languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' },
}).run('database-through-runtime', rule, {
  valid: [
    { filename: file, code: "import type { PrismaClient } from '@prisma/client';" },
    { filename: file, code: "import { Prisma } from '@prisma/client';" },
    {
      filename: '/repo/apps/api/src/shared/infrastructure/data/prisma/DatabaseRuntime.ts',
      code: "import pg from 'pg'; new pg.Pool();",
    },
  ],
  invalid: [
    {
      filename: file,
      code: "import { Pool as Other } from 'pg'; new Other();",
      errors: [{ messageId: 'owner' }],
    },
    {
      filename: file,
      code: "import pg from 'pg'; new pg.Pool();",
      errors: [{ messageId: 'owner' }],
    },
    {
      filename: file,
      code: "import { PrismaClient as Client } from '@prisma/client'; new Client();",
      errors: [{ messageId: 'owner' }],
    },
    {
      filename: file,
      code: "import { PrismaPg } from '@prisma/adapter-pg';",
      errors: [{ messageId: 'owner' }],
    },
    { filename: file, code: "import('pg');", errors: [{ messageId: 'owner' }] },
    { filename: file, code: "export { Pool } from 'pg';", errors: [{ messageId: 'owner' }] },
  ],
});
