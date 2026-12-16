// `rogo/cr-facts-through-the-store` — a CR fact is read and written only through the CR store
// (`ICrStore`, _plans/one-cr-store.md 3.5, 10.1). Its tables are reached by the store's adapter
// alone (`PrismaCrStore*.ts`, which eslint.config.js leaves out of the rule); anywhere else, a reach
// into one is reported, with no exception:
//
//   - a Prisma delegate call on one of the CR models — `<client>.<model>.<method>(…)` whatever the
//     client is called: `prisma.personAsk.findMany`, `tx.stepIn.update`, `db.crEvidence.create`
//     (an aliased client, a transaction's), with `<method>` one of Prisma's delegate methods;
//   - one of the CR relations in an `include` or `select` (`include: { personAsks: true }`), which
//     reads the table through another model;
//   - a CR table named in raw SQL: the text of a `$queryRaw` / `$executeRaw` / `Prisma.sql`
//     template, or of a `$queryRawUnsafe` / `$executeRawUnsafe` string — `change_requests.<table>`,
//     or the bare table name where no other schema qualifies it (`run_insights.step_ins` is not
//     the CR's).
//
// Every CR fact moved in (Phase 10.1): the allow-list it kept while they moved is gone, and so is
// its option. `scripts/cr-facts-check.mjs` runs the rule over every file that names a CR table.
//
// Out of it: a model reached through a computed or destructured delegate (`prisma[name]`,
// `const { stepIn } = prisma`), and SQL built outside a template or string literal — the rule sees
// one file's syntax, not the values a string is built from.

// Prisma's delegate methods: a member chain ending in one of these is a table call.
const DELEGATE_METHODS = new Set([
  'aggregate',
  'count',
  'create',
  'createMany',
  'createManyAndReturn',
  'delete',
  'deleteMany',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
]);

const RAW_TAGS = new Set(['$queryRaw', '$executeRaw', 'sql']);
const RAW_CALLS = new Set(['$queryRawUnsafe', '$executeRawUnsafe']);

function propertyName(node) {
  if (node === null || node === undefined) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  return null;
}

function memberName(node) {
  if (node?.type !== 'MemberExpression' || node.computed) return null;
  return propertyName(node.property);
}

function escapePattern(text) {
  return text.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);
}

// A table named in SQL text: qualified by `change_requests.`, or bare where nothing qualifies it.
// The names are the config's fixed list, escaped.
function tablePattern(tables) {
  const names = tables.map((table) => escapePattern(table)).join('|');
  // eslint-disable-next-line security/detect-non-literal-regexp -- built from the config's escaped table names
  return new RegExp(
    String.raw`(?:\bchange_requests"?\."?(${names})"?(?![\w])|(?<![\w."])"?(${names})"?(?![\w.]))`,
    'u',
  );
}

// A table named in SQL text only as `change_requests.<table>` (a bare `cr` is anything).
function qualifiedTablePattern(tables) {
  const names = tables.map((table) => escapePattern(table)).join('|');
  // eslint-disable-next-line security/detect-non-literal-regexp -- built from the config's escaped table names
  return new RegExp(String.raw`\bchange_requests"?\."?(${names})"?(?![\w])`, 'u');
}

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'CR facts are read and written only through the CR store' },
    schema: [
      {
        type: 'object',
        properties: {
          models: { type: 'array', items: { type: 'string' } },
          relations: { type: 'array', items: { type: 'string' } },
          tables: { type: 'array', items: { type: 'string' } },
          // Tables only ever reported qualified (`change_requests.cr`): a bare `cr` is anything.
          qualifiedOnly: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      model:
        '`{{model}}` is a CR table: read and write it through the CR store (`ICrStore`), not Prisma ({{how}}).',
      relation:
        '`{{relation}}` reads a CR table through another model: read it through the CR store (`ICrStore`).',
      sql: 'Raw SQL names the CR table `{{table}}`: read and write it through the CR store (`ICrStore`).',
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const models = new Set(options.models);
    const relations = new Set(options.relations);
    const qualifiedOnly = options.qualifiedOnly ?? [];
    const bare = (options.tables ?? []).filter((table) => !qualifiedOnly.includes(table));
    const barePattern = bare.length === 0 ? null : tablePattern(bare);
    const qualifiedPattern =
      qualifiedOnly.length === 0 ? null : qualifiedTablePattern(qualifiedOnly);
    function report(node, messageId, data) {
      context.report({ node, messageId, data });
    }

    function tableIn(text) {
      const bareMatch = barePattern?.exec(text);
      if (bareMatch) return bareMatch[1] ?? bareMatch[2];
      const qualified = qualifiedPattern?.exec(text);
      return qualified ? qualified[1] : null;
    }

    function checkSql(node, text) {
      const table = tableIn(text);
      if (table !== null && table !== undefined) report(node, 'sql', { table });
    }

    return {
      MemberExpression(node) {
        const model = memberName(node);
        if (model === null || !models.has(model)) return;
        const parent = node.parent;
        if (parent?.type !== 'MemberExpression' || parent.object !== node) return;
        const method = memberName(parent);
        if (method === null || !DELEGATE_METHODS.has(method)) return;
        report(node.property, 'model', { model, how: `.${model}.${method}` });
      },
      Property(node) {
        const relation = propertyName(node.key);
        if (relation === null || !relations.has(relation) || node.computed) return;
        const owner = node.parent?.parent;
        if (owner?.type !== 'Property') return;
        const role = propertyName(owner.key);
        if (role !== 'include' && role !== 'select') return;
        report(node.key, 'relation', { relation });
      },
      TaggedTemplateExpression(node) {
        const tag = node.tag;
        const name = tag.type === 'MemberExpression' ? memberName(tag) : propertyName(tag);
        if (name === null || !RAW_TAGS.has(name)) return;
        checkSql(node, node.quasi.quasis.map((quasi) => quasi.value.cooked ?? '').join(' '));
      },
      CallExpression(node) {
        const name = memberName(node.callee);
        if (name === null || !RAW_CALLS.has(name)) return;
        const [first] = node.arguments;
        if (first?.type === 'Literal' && typeof first.value === 'string') {
          checkSql(node, first.value);
        } else if (first?.type === 'TemplateLiteral') {
          checkSql(node, first.quasis.map((quasi) => quasi.value.cooked ?? '').join(' '));
        }
      },
    };
  },
};

export default rule;
