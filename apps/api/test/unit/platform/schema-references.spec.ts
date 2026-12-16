// The schema-reference scanner (`scripts/schema-refs.ts`; _plans/mvp-rework/13-schemas-by-domain.md,
// "Test seam", step 1), on fixtures — one per SQL context the repository uses today, and each
// parsing case the rules turn on. Its rules over the repository are the `schema:refs` stage of
// `pnpm check` (`schema:refs -- --check`, at the end of this file). No database.
//
// The scanner skips this file in its repository scans: the fixtures below are wrong on purpose.
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the fixtures are source text holding `${…}`

import { describe, expect, it } from 'vitest';

import {
  analyzeSql,
  buildCatalog,
  type Catalog,
  DECLARED_FUNCTIONS,
  DECLARED_VIEWS,
  domainSchemas,
  grafanaExplainSql,
  grafanaQueries,
  grafanaSqlOf,
  HOLE,
  MODELS_AT_DESIGN,
  NIL_UUID,
  type PrismaLayout,
  parsePrismaSchema,
  REPO_ROOT,
  ruleA,
  ruleB,
  ruleCPrime,
  ruleCText,
  ruleD,
  ruleDPrime,
  type SqlSite,
  shellSites,
  tsSites,
} from '../../../scripts/schema-refs.js';

const FIXTURE_SCHEMA = `
datasource db {
  provider = "postgresql"
  schemas  = ["public", "run_records", "dispatch", "agent_execution"]
}

enum Kind {
  a
  b
}

model Thing {
  id      String @id @db.Uuid
  kind    Kind
  label   String @map("the_label")
  parent  Other  @relation(fields: [otherId], references: [id])
  otherId String @map("other_id")
  // a comment line
  @@map("things")
  @@schema("public")
}

model Other {
  id     String @id
  things Thing[]

  @@map("others")
  @@schema("dispatch")
}

model RunRecordSetting {
  key   String @id @db.VarChar(100)
  value String @db.Text

  @@map("settings")
  @@schema("run_records")
}
`;

const layout = parsePrismaSchema(FIXTURE_SCHEMA);
const catalog: Catalog = buildCatalog(layout);

function only<T>(items: readonly T[]): T {
  expect(items).toHaveLength(1);
  const [first] = items;
  if (first === undefined) throw new Error('no item');
  return first;
}

function site(sql: string, file = 'fixture.ts'): SqlSite {
  return { file, line: 1, context: '$queryRaw', sql };
}

describe('schema.prisma', () => {
  it('reads each model’s schema, table and scalar columns, and the datasource’s schemas', () => {
    expect(layout.schemas).toEqual(['public', 'run_records', 'dispatch', 'agent_execution']);
    expect(layout.models).toEqual([
      {
        name: 'Thing',
        schema: 'public',
        table: 'things',
        columns: ['id', 'kind', 'the_label', 'other_id'],
      },
      { name: 'Other', schema: 'dispatch', table: 'others', columns: ['id'] },
      {
        name: 'RunRecordSetting',
        schema: 'run_records',
        table: 'settings',
        columns: ['key', 'value'],
      },
    ]);
    expect([...catalog.tables.keys()]).toEqual([
      'public.things',
      'dispatch.others',
      'run_records.settings',
    ]);
  });
});

describe('SQL contexts (TypeScript)', () => {
  it('reads a $queryRaw / $executeRaw tagged template, its substitutions as holes', () => {
    const [query, execute] = tsSites(
      [
        'const rows = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM public.things WHERE id = ${id}::uuid`;',
        'await tx.$executeRaw`DELETE FROM run_records.settings WHERE key = ${key}`;',
      ].join('\n'),
      'a.ts',
    );
    expect(query).toEqual({
      file: 'a.ts',
      line: 1,
      context: '$queryRaw',
      sql: `SELECT id FROM public.things WHERE id = ${HOLE}::uuid`,
    });
    expect(execute?.context).toBe('$executeRaw');
    expect(execute?.line).toBe(2);
  });

  it('reads Prisma.sql fragments and Prisma.raw, and the call form of $queryRaw only once', () => {
    const sites = tsSites(
      'const q = prisma.$queryRaw(Prisma.sql`SELECT 1 FROM public.things`); Prisma.raw(\'"x"\');',
      'b.ts',
    );
    expect(sites.map((s) => s.context)).toEqual(['Prisma.sql', 'Prisma.raw']);
  });

  it('reads $queryRawUnsafe / $executeRawUnsafe with a string, and a constant passed by name', () => {
    const sites = tsSites(
      [
        'const OLD_TABLE = `CREATE TABLE "dispatch"."settings" (x int)`;',
        "const VIEW = 'v_numbers';",
        'await tx.$executeRawUnsafe(OLD_TABLE);',
        "await admin.$queryRawUnsafe('SELECT 1 FROM ' + 'public.things');",
        'await grafana.$queryRawUnsafe(`SELECT count(*) FROM run_audit.${VIEW}`);',
        'await grafana.$queryRawUnsafe(`SELECT count(*) FROM run_audit.${view}`);',
      ].join('\n'),
      'c.ts',
    );
    expect(sites.map((s) => [s.context, s.sql])).toEqual([
      ['$executeRawUnsafe', 'CREATE TABLE "dispatch"."settings" (x int)'],
      ['$queryRawUnsafe', 'SELECT 1 FROM public.things'],
      // A constant inlines; a loop variable is a hole.
      ['$queryRawUnsafe', 'SELECT count(*) FROM run_audit.v_numbers'],
      ['$queryRawUnsafe', `SELECT count(*) FROM run_audit.${HOLE}`],
    ]);
  });

  it('reads every test helper, and a file’s own wrapper of one, but not a helper’s body', () => {
    const sites = tsSites(
      [
        'function psql(sql: string): string { return dockerExec(PG, `psql -U rogo -tA -c "${sql}"`); }',
        String.raw`function rows(sql: string): string[] { return psql(sql).split('\n'); }`,
        "psql('SELECT 1 FROM public.things');",
        "psqlExec('DELETE FROM public.things');",
        "psqlQuery('SELECT 2 FROM public.things');",
        "psqlText('SELECT 3 FROM public.things');",
        "psqlFirstLine('SELECT 4 FROM public.things');",
        "dbQuery('SELECT 5 FROM public.things');",
        "rows('SELECT 6 FROM public.things');",
        "psqlExec(`INSERT INTO public.things (id)\n  SELECT gen_random_uuid()`.replaceAll('\\n', ' '));",
      ].join('\n'),
      'd.ts',
    );
    const helpers = sites.filter((s) => s.context === 'helper').map((s) => s.sql);
    expect(helpers).toEqual([
      'SELECT 1 FROM public.things',
      'DELETE FROM public.things',
      'SELECT 2 FROM public.things',
      'SELECT 3 FROM public.things',
      'SELECT 4 FROM public.things',
      'SELECT 5 FROM public.things',
      'SELECT 6 FROM public.things',
      'INSERT INTO public.things (id)   SELECT gen_random_uuid()',
    ]);
    // The helper's own `psql … -c "${sql}"` is read too: a hole, nothing named.
    expect(sites.filter((s) => s.context === 'psql -c').map((s) => s.sql)).toEqual([HOLE]);
  });

  it('reads `psql … -c "…"` inside any string', () => {
    const sites = tsSites(
      'execSync(`docker exec ${PG_CONTAINER} psql -U rogo -d rogo -c "TRUNCATE agent_sessions, activity_records CASCADE"`);',
      'e.ts',
    );
    expect(only(sites)).toMatchObject({
      context: 'psql -c',
      sql: 'TRUNCATE agent_sessions, activity_records CASCADE',
    });
  });

  it('reads the stdin `input` of execSync / spawnSync running psql, and nothing else’s', () => {
    const sites = tsSites(
      [
        'execSync(`docker exec -i ${PG_CONTAINER} psql -U rogo -d rogo -tA`, {',
        "  encoding: 'utf8',",
        '  input:',
        "    `INSERT INTO change_requests (id, slug) VALUES ('${id}', '${slug}') ` +",
        '    `ON CONFLICT (id) DO NOTHING;`,',
        '});',
        "spawnSync('docker', ['exec', '-i', PG, 'psql', '-U', 'rogo'], { input: 'SELECT 1 FROM public.things' });",
        "execSync('git apply', { input: 'diff --git a/x b/x' });",
      ].join('\n'),
      'f.ts',
    );
    expect(sites.map((s) => [s.context, s.line, s.sql])).toEqual([
      [
        'stdin',
        3,
        `INSERT INTO change_requests (id, slug) VALUES ('${HOLE}', '${HOLE}') ON CONFLICT (id) DO NOTHING;`,
      ],
      ['stdin', 7, 'SELECT 1 FROM public.things'],
    ]);
  });

  it('marks SQL it cannot read (a file read at run time) as unreadable', () => {
    const sites = tsSites(
      "const MIGRATION = readFileSync('m.sql', 'utf8');\nawait tx.$executeRawUnsafe(MIGRATION);",
      'g.ts',
    );
    expect(only(sites).sql).toBeNull();
  });

  it('skips a file that names no SQL context at all', () => {
    expect(tsSites("const x = 'SELECT 1 FROM nowhere';", 'h.ts')).toEqual([]);
  });
});

describe('SQL contexts (shell and Grafana)', () => {
  it('reads inflight_psql "…" and psql -c / -tAc "…", shell variables as holes', () => {
    const text = [
      'inflight_psql() {',
      '  docker compose exec -T postgres psql -U rogo -d "$ROGO_PG_DB" -tAc "$1" 2>/dev/null',
      '}',
      'n="$(inflight_psql "select count(*) from change_requests where $INFLIGHT_WHERE" || echo 0)"',
    ].join('\n');
    expect(shellSites(text, 'deploy.sh').map((s) => [s.context, s.line, s.sql])).toEqual([
      ['inflight_psql', 4, `select count(*) from change_requests where ${HOLE}`],
      ['psql -c', 2, HOLE],
    ]);
  });

  it('reads rawSql and a query variable from dashboards (JSON) and alerts (YAML), with lines', () => {
    const dashboard = JSON.stringify(
      {
        templating: {
          list: [
            { type: 'datasource', query: 'grafana-postgresql-datasource' },
            { type: 'query', query: 'SELECT change_request_id FROM run_audit.v_latest_audits' },
          ],
        },
        panels: [
          {
            targets: [
              {
                rawSql:
                  "SELECT 1 FROM run_audit.v_numbers WHERE change_request_id = '${changeRequestId}'",
              },
            ],
          },
        ],
      },
      null,
      2,
    );
    const queries = grafanaQueries(dashboard, 'd.json');
    expect(queries.map((q) => q.raw)).toEqual([
      'SELECT change_request_id FROM run_audit.v_latest_audits',
      "SELECT 1 FROM run_audit.v_numbers WHERE change_request_id = '${changeRequestId}'",
    ]);
    expect(queries.map((q) => q.line)).toEqual([10, 18]);
    const alert = [
      'groups:',
      '  - rules:',
      '      - data:',
      '          - model:',
      '              rawSql: SELECT now() AS time, count(*) AS value FROM run_audit.v_audit_overdue',
    ].join('\n');
    expect(grafanaQueries(alert, 'a.yaml')).toEqual([
      {
        file: 'a.yaml',
        line: 5,
        raw: 'SELECT now() AS time, count(*) AS value FROM run_audit.v_audit_overdue',
      },
    ]);
  });

  it('reads Grafana macros as calls and variables as holes', () => {
    expect(
      grafanaSqlOf("WHERE $__timeFilter(sealed_at) AND id = '${changeRequestId}' AND x = $ds"),
    ).toBe(`WHERE __grafana_timeFilter(sealed_at) AND id = '${HOLE}' AND x = ${HOLE}`);
  });

  it('rewrites the macros it knows into SQL Postgres can EXPLAIN, and refuses any other', () => {
    expect(
      grafanaExplainSql(
        "SELECT $__timeGroupAlias(sealed_at, 1d), count(*) FROM v WHERE $__timeFilter(sealed_at) AND id = '${changeRequestId}'",
      ),
    ).toBe(
      `SELECT date_trunc('hour', sealed_at) AS "time", count(*) FROM v WHERE sealed_at > now() - interval '1 day' AND id = '${NIL_UUID}'`,
    );
    expect(() => grafanaExplainSql('SELECT 1 WHERE $__unixEpochFilter(t)')).toThrow(
      /__unixEpochFilter/,
    );
    expect(() => grafanaExplainSql("SELECT 1 WHERE x = '${other}'")).toThrow(/\$\{other\}/);
  });
});

function parts(sql: string): (string | null)[][] {
  return analyzeSql(sql).qualified.map((r) => [...r.parts]);
}

describe('SQL analysis', () => {
  it('resolves quoted identifiers as unquoted ones', () => {
    expect(parts('SELECT 1 FROM "run_records"."settings" s')).toEqual([
      ['run_records', 'settings'],
    ]);
    expect(parts('SELECT "Mixed"."Case" FROM x')).toEqual([['Mixed', 'Case']]);
    expect(parts('SELECT 1 FROM RUN_RECORDS.Settings')).toEqual([['run_records', 'settings']]);
  });

  it('keeps a `${…}` after a schema name as a hole', () => {
    expect(parts(`SELECT count(*) FROM run_audit.${HOLE}`)).toEqual([['run_audit', null]]);
    expect(analyzeSql(`SELECT 1 FROM ${HOLE} LIMIT 1`).dynamicTables).toBe(1);
  });

  it('reads three-part references', () => {
    const { qualified } = analyzeSql(
      `INSERT INTO run_records.settings (key, value) VALUES (${HOLE}, ${HOLE})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
         WHERE split_part(run_records.settings.value, '|', 2)::timestamptz < now()
       RETURNING key`,
    );
    expect(qualified.map((r) => [r.parts.join('.'), r.tablePosition])).toEqual([
      ['run_records.settings', true],
      ['excluded.value', false],
      ['run_records.settings.value', false],
    ]);
  });

  it('does not count a CTE as a bare table', () => {
    const sql = `WITH recent AS (SELECT id FROM public.things), older(id) AS MATERIALIZED (SELECT 1)
      SELECT * FROM recent JOIN older USING (id)`;
    expect(analyzeSql(sql).bare).toEqual([]);
  });

  it('does not count a LATERAL item or a function in FROM as a table', () => {
    const sql = `SELECT call.value FROM agent_turns t
      CROSS JOIN LATERAL jsonb_array_elements(t.tool_calls) WITH ORDINALITY AS call(value, idx)
      JOIN LATERAL (SELECT 1 FROM public.things) x ON true, unnest(${HOLE}::text[]) AS u(name)`;
    expect(analyzeSql(sql).bare).toEqual(['agent_turns']);
  });

  it('does not read extract(… FROM x), substring(… FROM …) or IS DISTINCT FROM as tables', () => {
    const sql = `SELECT extract(epoch FROM requested_at), substring(title FROM 1 FOR 3) FROM redo_requests
      WHERE a IS DISTINCT FROM b`;
    expect(analyzeSql(sql).bare).toEqual(['redo_requests']);
  });

  it('does not read IMPORT FOREIGN SCHEMA’s FROM SERVER, INTO or LIMIT TO as tables', () => {
    expect(
      analyzeSql(
        'IMPORT FOREIGN SCHEMA dispatch LIMIT TO (actions) FROM SERVER src INTO repeat_src__dispatch',
      ),
    ).toEqual({ qualified: [], bare: [], dynamicTables: 0 });
    expect(analyzeSql(`IMPORT FOREIGN SCHEMA ${HOLE} FROM SERVER src INTO ${HOLE}`).bare).toEqual(
      [],
    );
    // Only that statement: a FROM elsewhere is still read.
    expect(
      analyzeSql('IMPORT FOREIGN SCHEMA s FROM SERVER src INTO t; SELECT 1 FROM things').bare,
    ).toEqual(['things']);
  });

  it('does not read DO UPDATE SET, FOR UPDATE or ON UPDATE as an UPDATE of a table', () => {
    expect(
      analyzeSql(
        'INSERT INTO public.things (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET id = EXCLUDED.id',
      ).bare,
    ).toEqual([]);
    expect(analyzeSql('SELECT id FROM public.things FOR UPDATE SKIP LOCKED').bare).toEqual([]);
    expect(analyzeSql('UPDATE things SET x = 1').bare).toEqual(['things']);
    expect(
      analyzeSql('WITH c AS (UPDATE things SET x = 1 RETURNING id) SELECT * FROM c').bare,
    ).toEqual(['things']);
  });

  it('reads TRUNCATE and FROM lists, INSERT INTO with a column list, and CREATE TABLE', () => {
    expect(analyzeSql('TRUNCATE agent_sessions, activity_records CASCADE').bare).toEqual([
      'agent_sessions',
      'activity_records',
    ]);
    expect(
      analyzeSql('SELECT 1 FROM customers c, generate_series(0, 79) n, products').bare,
    ).toEqual(['customers', 'products']);
    expect(analyzeSql('INSERT INTO change_requests (id) VALUES (1)').bare).toEqual([
      'change_requests',
    ]);
    expect(parts('CREATE TABLE IF NOT EXISTS run_audit.grants_probe (x int)')).toEqual([
      ['run_audit', 'grants_probe'],
    ]);
  });

  it('knows a qualifier that is the statement’s own relation or alias', () => {
    const { qualified } = analyzeSql(
      'UPDATE public.change_requests SET x = 1 WHERE change_requests.id = 2 AND cr.y = 3',
    );
    expect(qualified.map((r) => [r.parts.join('.'), r.qualifierIsAlias])).toEqual([
      ['public.change_requests', false],
      ['change_requests.id', true],
      ['cr.y', false],
    ]);
  });

  it('marks a call, and skips a type after ::', () => {
    const { qualified } = analyzeSql('SELECT run_records.purge($1), x::public.vector FROM y');
    expect(qualified.map((r) => [r.parts.join('.'), r.call])).toEqual([
      ['run_records.purge', true],
    ]);
  });

  it('ignores string literals, dollar quotes and comments', () => {
    const sql = `SELECT 'FROM foo', $snap$FROM bar$snap$ -- FROM baz
      /* FROM qux */ FROM public.things`;
    expect(analyzeSql(sql).bare).toEqual([]);
    expect(parts(sql)).toEqual([['public', 'things']]);
  });

  it('splits statements on ;', () => {
    const { bare } = analyzeSql('DELETE FROM a; WITH a AS (SELECT 1) SELECT * FROM a');
    expect(bare).toEqual(['a']);
  });
});

describe('the rules, on fixtures', () => {
  it('A: a table, a three-part column, a declared view and function, a test-created object resolve', () => {
    const fixture: Catalog = {
      ...catalog,
      schemas: new Set([...catalog.schemas, 'run_audit']),
      views: new Set(['run_audit.v_numbers']),
      functions: new Set(['run_records.purge']),
    };
    const sql = [
      'SELECT 1 FROM public.things t JOIN run_audit.v_numbers n ON true',
      'WHERE run_records.settings.value IS NULL AND run_records.purge(1)',
      'AND EXISTS (SELECT 1 FROM run_audit.grants_probe) AND EXISTS (SELECT 1 FROM dispatch.settings)',
      `AND EXISTS (SELECT 1 FROM run_audit.${HOLE}) AND pg_catalog.now() IS NOT NULL`,
    ].join(' ');
    expect(ruleA([site(sql)], fixture)).toEqual([]);
  });

  it('A: an unknown table, view, column or function fails, naming the site', () => {
    const sql = [
      'SELECT run_records.nope(1) FROM public.missing',
      'JOIN run_records.settings s ON run_records.settings.missing_column = 1',
    ].join(' ');
    expect(ruleA([{ ...site(sql, 'x.ts'), line: 7 }], catalog)).toEqual([
      { rule: 'A', file: 'x.ts', line: 7, message: 'no table or view public.missing' },
      { rule: 'A', file: 'x.ts', line: 7, message: 'no function run_records.nope' },
      {
        rule: 'A',
        file: 'x.ts',
        line: 7,
        message: 'no column run_records.settings.missing_column',
      },
    ]);
  });

  it('A: a table-qualified column and a non-schema qualifier are not schema references', () => {
    const sql = 'SELECT dispatch.id, t.id FROM dispatch.others dispatch, public.things t';
    expect(ruleA([site(sql)], catalog)).toEqual([]);
  });

  it('A: an unreadable site is skipped', () => {
    expect(ruleA([{ ...site(''), sql: null }], catalog)).toEqual([]);
  });

  it('B: a bare table fails; _prisma_migrations, pg_* and deploy.sh’s change_requests do not', () => {
    const sites = [
      site('SELECT 1 FROM change_requests JOIN agents a ON true'),
      site('SELECT migration_name FROM _prisma_migrations, pg_extension'),
      {
        ...site(`select count(*) from change_requests where ${HOLE}`, '_rogo/deploy.sh'),
        line: 279,
      },
      { ...site('select 1 from agents', '_rogo/deploy.sh'), line: 290 },
    ];
    expect(ruleB(sites).map((v) => [v.file, v.line, v.message])).toEqual([
      ['fixture.ts', 1, 'bare table name change_requests'],
      ['fixture.ts', 1, 'bare table name agents'],
      ['_rogo/deploy.sh', 290, 'bare table name agents'],
    ]);
  });

  it("C': a retired schema followed by `.` in SQL fails, `${…}` and quotes included", () => {
    const sites = [
      site(`SELECT count(*) FROM run_audit.${HOLE}`),
      site('SELECT 1 FROM "run_audit"."claims"'),
      site('SELECT 1 FROM run_insights.claims, my_run_audit.x, t.run_audit'),
    ];
    expect(ruleCPrime(sites, ['run_audit']).map((v) => v.message)).toEqual([
      'retired schema run_audit in SQL',
      'retired schema run_audit in SQL',
    ]);
    expect(ruleCPrime(sites, [])).toEqual([]);
  });

  it('C: a retired schema.object in a comment, Markdown or YAML fails; TS property access does not', () => {
    const retired = new Set(['attachments.files', 'run_audit.v_numbers']);
    const tsText = [
      '// Reads attachments.files by id.',
      'const n = attachments.files.length; /* run_audit.v_numbers */',
      'const s = "attachments.files";',
    ].join('\n');
    expect(ruleCText(tsText, 'x.ts', retired).map((v) => [v.line, v.message])).toEqual([
      [1, 'retired attachments.files'],
      [2, 'retired run_audit.v_numbers'],
    ]);
    expect(
      ruleCText('Grafana reads\n`run_audit.v_numbers` and attachments.ts.', 'doc.md', retired).map(
        (v) => v.line,
      ),
    ).toEqual([2]);
    expect(ruleCText('a: run_audit.v_numbers', 'x.yaml', retired)).toHaveLength(1);
  });

  it('D: every @@schema a domain and datasource.schemas the used set plus public', () => {
    const good: PrismaLayout = {
      schemas: ['public', 'dispatch', 'run_insights'],
      models: [
        { name: 'A', schema: 'dispatch', table: 'a', columns: [] },
        { name: 'B', schema: 'run_insights', table: 'b', columns: [] },
      ],
    };
    const domains = ['dispatch', 'run_insights', 'shared'];
    expect(ruleD(good, domains)).toEqual([]);
    const bad: PrismaLayout = {
      schemas: ['public', 'dispatch', 'run_audit', 'shared'],
      models: [...good.models, { name: 'C', schema: 'run_audit', table: 'c', columns: [] }],
    };
    expect(ruleD(bad, domains).map((v) => v.message)).toEqual([
      'C is in run_audit, no domain',
      'datasource.schemas is [dispatch, public, run_audit, shared], the schemas used plus public are [dispatch, public, run_audit, run_insights]',
    ]);
  });

  it("D': a model of c89b6044 may stay where it is; a new model goes to a domain schema", () => {
    const fixture: PrismaLayout = {
      schemas: [],
      models: [
        { name: 'RunAudit', schema: 'run_audit', table: 'audits', columns: [] },
        { name: 'SessionLease', schema: 'agent_execution', table: 'session_leases', columns: [] },
        { name: 'NewThing', schema: 'run_audit', table: 'new_things', columns: [] },
        { name: 'NewPublic', schema: null, table: 'new_public', columns: [] },
      ],
    };
    expect(ruleDPrime(fixture, ['agent_execution', 'run_insights']).map((v) => v.message)).toEqual([
      expect.stringMatching(/^NewThing is new since 13 was designed and lands in run_audit;/),
      expect.stringMatching(/^NewPublic is new since 13 was designed and lands in public;/),
    ]);
  });
});

describe('the declared lists', () => {
  it('freezes the 113 models of c89b6044', () => {
    expect(MODELS_AT_DESIGN).toHaveLength(113);
    expect(new Set(MODELS_AT_DESIGN).size).toBe(113);
  });

  // 22 → 24 (19 → 21 Grafana reads): 04's `run_insights.v_step_ins` and `v_step_in_stats`.
  // 24 → 25 (21 → 22): `run_insights.v_record_audits`, every run's audit of a redone CR
  // (_plans/one-redo-always-available.md 1.8).
  // 29 → 30 (26 → 27): `run_insights.v_plan_month`, a plan's month
  // (_plans/tokens-and-cost-everywhere.md 6.3–6.5).
  it('declares 30 views (27 Grafana reads) and 9 functions, each once', () => {
    expect(DECLARED_VIEWS).toHaveLength(30);
    expect(DECLARED_VIEWS.filter((v) => v.grafana)).toHaveLength(27);
    expect(new Set(DECLARED_VIEWS.map((v) => `${v.schema}.${v.name}`)).size).toBe(30);
    expect(new Set(DECLARED_FUNCTIONS).size).toBe(9);
  });

  it('reads the eleven domains from the functional area list', () => {
    expect(domainSchemas(REPO_ROOT)).toEqual([
      'product',
      'work_tracking',
      'change_requests',
      'agent_execution',
      'dispatch',
      'governance',
      'models',
      'run_insights',
      'organization',
      'platform',
      'shared',
    ]);
  });
});

// The repository against these rules (A, B, C, C', D) and the scan against what it must find is
// `pnpm --filter @rogo/api schema:refs -- --check` (`checkRepository`), its own `pnpm check` stage:
// rule C alone reads every .ts, .tsx, .md and .yaml file of the repository.
