// `rogo/cr-facts-through-the-store` (cr-facts-through-the-store.js; one-cr-store 3.5): a CR table is
// reached only through the CR store — a delegate call on a CR model through any client (a
// transaction's, an aliased one), a CR relation in an include or a select, a CR table in raw SQL
// are reported, in any file the rule sees: it has no allow-list (one-cr-store 10.1), and its
// options refuse one. Syntax only, so the cases are plain JavaScript under ESLint's default parser. Run by `pnpm test:eslint-rules`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Linter, RuleTester } from 'eslint';

import config from './cr-facts.json' with { type: 'json' };
import rule from './cr-facts-through-the-store.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

const options = [config];
const at = (file) => `${process.cwd()}/${file}`;
const model = (name, method) => ({
  messageId: 'model',
  data: { model: name, how: `.${name}.${method}` },
});
const sql = (table) => ({ messageId: 'sql', data: { table } });

tester.run('cr-facts-through-the-store', rule, {
  valid: [
    // Not a CR model, and a CR model's name that is no delegate call.
    { code: 'await prisma.repository.findMany({});', options },
    { code: 'const asked = state.personAsk; row.stepIn.id;', options },
    { code: 'const view = { stepIn: cr.stepIn ?? null };', options },
    // A relation name outside include/select, and a generic key inside one.
    { code: 'const out = { personAsks: [] };', options },
    { code: 'await prisma.agent.findMany({ include: { modelEntry: true } });', options },
    // Another schema's table of the same name, and a word in prose SQL.
    { code: 'await tx.$queryRaw`SELECT 1 FROM run_insights.step_ins`;', options },
    { code: 'await tx.$queryRaw`SELECT cr FROM shared.event_log`;', options },
    // An untagged template is not SQL.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the code under test, as source text
    { code: 'const label = `person_asks of ${id}`;', options },
  ],
  invalid: [
    {
      code: 'await prisma.personAsk.findMany({});',
      options,
      errors: [model('personAsk', 'findMany')],
    },
    // Through a transaction, and an aliased client.
    {
      code: 'await prisma.$transaction(async (tx) => { await tx.stepIn.update({}); });',
      options,
      errors: [model('stepIn', 'update')],
    },
    {
      code: 'const db = prisma; await db.crEvidence.create({ data: {} });',
      options,
      errors: [model('crEvidence', 'create')],
    },
    {
      code: 'this.prisma.activityRecord.findUniqueOrThrow({});',
      options,
      errors: [model('activityRecord', 'findUniqueOrThrow')],
    },
    // Through another model's include or select.
    {
      code: 'await prisma.changeRequest.findUnique({ include: { crDocument: { select: { doc: true } } } });',
      options,
      errors: [{ messageId: 'relation', data: { relation: 'crDocument' } }],
    },
    {
      code: 'await prisma.changeRequest.findMany({ select: { personAsks: true } });',
      options,
      errors: [{ messageId: 'relation', data: { relation: 'personAsks' } }],
    },
    // Raw SQL: qualified, quoted, bare, a `Prisma.sql` fragment, an unsafe string.
    {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the code under test, as source text
      code: 'await tx.$queryRaw`SELECT * FROM change_requests.person_asks WHERE id = ${id}`;',
      options,
      errors: [sql('person_asks')],
    },
    {
      code: 'await tx.$executeRaw`UPDATE "change_requests"."cr" SET version = 1`;',
      options,
      errors: [sql('cr')],
    },
    {
      code: 'await tx.$queryRaw`SELECT 1 FROM step_rounds r`;',
      options,
      errors: [sql('step_rounds')],
    },
    {
      code: 'const part = Prisma.sql`JOIN change_requests.cr_outbox s ON s.cr_id = c.id`;',
      options,
      errors: [sql('cr_outbox')],
    },
    {
      code: "await prisma.$queryRawUnsafe('DELETE FROM change_requests.redo_requests');",
      options,
      errors: [sql('redo_requests')],
    },
    // No allow-list (10.1): a folded model's delegate and a raw SQL read of a CR table fail in
    // any file outside the store's adapter — one of the files that used to be listed included.
    {
      code: 'await tx.redoRequest.findMany({ where: { changeRequestId } });',
      options,
      filename: at(
        'apps/api/src/change-requests/infrastructure/data/prisma/PrismaPipelineFacts.ts',
      ),
      errors: [model('redoRequest', 'findMany')],
    },
    {
      code: 'await this.prisma.$queryRaw`SELECT id FROM change_requests.activity_records WHERE change_request_id = $1`;',
      options,
      filename: at(
        'apps/api/src/run-insights/infrastructure/data/prisma/run-record/PrismaRunRecordWork.ts',
      ),
      errors: [sql('activity_records')],
    },
    {
      code: "await db.$queryRaw`SELECT doc->'progress' FROM change_requests.cr WHERE cr_id = $1`;",
      options,
      filename: at(
        'apps/api/src/work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemStore.ts',
      ),
      errors: [sql('cr')],
    },
  ],
});

// The option is gone: an allow-list is refused by the rule's schema.
describe('cr-facts-through-the-store has no allow option', () => {
  it('refuses an `allow` list in its options', () => {
    const linter = new Linter();
    const verify = (ruleOptions) =>
      linter.verify('export const x = 1;', {
        plugins: { rogo: { rules: { 'cr-facts-through-the-store': rule } } },
        rules: { 'rogo/cr-facts-through-the-store': ['error', ruleOptions] },
      });
    assert.deepEqual(verify(config), []);
    assert.throws(() => verify({ ...config, allow: ['apps/api/src/listed.ts'] }), /allow/);
  });
});
