// `rogo/use-shared-primitives` — each small helper has one copy, in its shared home
// (_plans/one-citation-reader-and-shared-helpers.md, 8.1). When two copies of "cut this text to N",
// "is this a record" or "read this heading" answer one input differently, an agent can be trapped
// between them (CR-12's planner resubmitted one plan 275 times in one attempt, 400 in the next).
// The homes:
//   - `@rogo/api-schemas/primitives` (packages/api-schemas/src/primitives/): text, slugs, lines,
//     repo paths, markdown, records, thrown values, durations;
//   - apps/api/src/shared/core/domain/: `content-digest.ts` (sha256, shortDigest), `fs-paths.ts`,
//     `timeout.ts` (withTimeout), `failure-evidence.ts` (the middle cut), `slug.ts`, and the
//     citation reader under `citation/`;
//   - packages/api-schemas/src/shared/schema-issues.ts.
//
// Outside them (eslint.config.js scopes the rule: the homes, specs, test helpers and the frozen
// surfaces are out of it), the rule reports:
//   - a function declaration, or a `const x = (…) =>` / `function` expression binding, named
//     `clip`, `clipped`, `cut`, `bounded`, `shortened`, `truncate`, `oneLine`, `collapse…`,
//     `isRecord`, `isPlainObject`, `isObject`, `escapeRegex`, `sleep`, `slugify`, `messageOf`,
//     `errorText`, `normalize…Path` or `underAnyPrefix` — a copy of a shared helper, whatever its
//     body (a local name that only delegates is a second name for one helper);
//   - an inline `e instanceof Error ? e.message : String(e)` (also `` `${e}` `` or a string literal
//     as the fallback, and the negated test) — that is `errorMessage(e[, fallback])`;
//   - a `createHash(…)` call (`crypto.createHash(…)` and an aliased import too) — `sha256` /
//     `shortDigest`;
//   - a markdown heading regex: a regex literal, or a `RegExp('…')` string, that starts `^#{`, or
//     `^#+` / `^##` before a blank (`\s`, ` `, `[ \t]`), optionally after a group opener or an
//     indent (`^(#{1,6})`, `^ {0,3}#{`) — `headings` / `sectionRange`. A single `^# ` is not one:
//     it is as often a shell or YAML comment.
//
// A copy that must stay is listed in the rule's `allow` option, by file, with what it keeps and
// why (`{ files, keep, reason }`). `keep` names a flagged function name, or one of the check names
// `inlineErrorMessage`, `createHash`, `headingRegex`; a `keep` the rule would never report, or an
// entry without a reason, is a config error.

const PRIMITIVES = '`@rogo/api-schemas/primitives`';

// Each flagged name, and what to use instead (the first family whose pattern matches advises).
const NAMED_COPIES = [
  {
    name: /^(?:clip|clipped|cut|shortened|truncate)$/,
    use: `\`truncate\` or \`tail\` from ${PRIMITIVES} (a middle cut is \`failureEvidence\`, apps/api/src/shared/core/domain/failure-evidence.ts)`,
  },
  {
    name: /^bounded$/,
    use: `\`truncate\` from ${PRIMITIVES} for text, \`withTimeout\` (apps/api/src/shared/core/domain/timeout.ts) for a promise`,
  },
  { name: /^oneLine$/, use: `\`oneLine\` or \`firstLine\` from ${PRIMITIVES}` },
  // `collapse` as a camelCase word: `collapse`, `collapseWhitespace`, not `collapsedKey`.
  { name: /^collapse(?![a-z])/, use: `\`collapseWhitespace\` from ${PRIMITIVES}` },
  { name: /^(?:isRecord|isPlainObject|isObject)$/, use: `\`isRecord\` from ${PRIMITIVES}` },
  { name: /^escapeRegex$/, use: `\`escapeRegex\` from ${PRIMITIVES}` },
  { name: /^sleep$/, use: '`setTimeout` from `node:timers/promises`' },
  { name: /^slugify$/, use: `\`slug(text, { fallback })\` from ${PRIMITIVES}` },
  { name: /^(?:messageOf|errorText)$/, use: `\`errorMessage(e, fallback?)\` from ${PRIMITIVES}` },
  { name: /^normalize(?:Path|[A-Z]\w*Path)$/, use: `\`normalizeRepoPath\` from ${PRIMITIVES}` },
  { name: /^underAnyPrefix$/, use: `\`isUnder\` from ${PRIMITIVES}` },
];

// The check names an allow entry may keep, besides a flagged function name.
const CHECKS = ['inlineErrorMessage', 'createHash', 'headingRegex'];

// What `keep` accepts: a check name or a flagged function name (the schema rejects anything else,
// so an entry cannot keep what the rule never reports).
const KEEP_PATTERN = [`^(?:${CHECKS.join('|')})$`, ...NAMED_COPIES.map(({ name }) => name.source)]
  .map((source) => `(?:${source})`)
  .join('|');

function adviceFor(name) {
  return NAMED_COPIES.find((copy) => copy.name.test(name))?.use ?? null;
}

// A heading regex's source: `^`, then any group openers and indents, then a heading run — `#{`,
// or `#+` / two or more `#` followed (past a closing `)`) by a blank.
const OPENERS = [
  '(?:',
  '(',
  String.raw`\s*`,
  String.raw`\s{0,3}`,
  String.raw`[ \t]*`,
  ' {0,3}',
  ' *',
  ' ?',
];
const NAMED_GROUP = /^\(\?<[A-Za-z_$][\w$]*>/;
// `#+` or two or more `#` (`##+` too), then any closing `)`; a blank must follow.
const OPEN_RUN = /^(?:#\+|##+\+?)\)?/;
const BLANKS = [String.raw`\s`, String.raw`\t`, '[ ', String.raw`[\s`, String.raw`[\t`, ' '];

function isHeadingRun(rest) {
  if (rest.startsWith('#{')) return true;
  const run = OPEN_RUN.exec(rest)?.[0];
  if (run === undefined) return false;
  const after = rest.slice(run.length);
  return BLANKS.some((blank) => after.startsWith(blank));
}

function isHeadingSource(pattern) {
  if (typeof pattern !== 'string' || !pattern.startsWith('^')) return false;
  let rest = pattern.slice(1);
  for (;;) {
    const group = NAMED_GROUP.exec(rest)?.[0] ?? OPENERS.find((opener) => rest.startsWith(opener));
    if (group === undefined) return isHeadingRun(rest);
    rest = rest.slice(group.length);
  }
}

// `<value> instanceof Error`, and whether it is negated (`!(<value> instanceof Error)`).
function errorTest(test) {
  let negated = false;
  let node = test;
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    negated = true;
    node = node.argument;
  }
  if (
    node.type === 'BinaryExpression' &&
    node.operator === 'instanceof' &&
    node.right.type === 'Identifier' &&
    node.right.name === 'Error'
  )
    return { value: node.left, negated };
  return null;
}

const CRYPTO_MODULES = new Set(['crypto', 'node:crypto']);

function unwrapChain(node) {
  return node?.type === 'ChainExpression' ? node.expression : node;
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Each small helper has one copy, in its shared home (one-citation-reader-and-shared-helpers 8.1).',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                // Repo-relative paths, no globs: an exception is one file, named.
                files: {
                  type: 'array',
                  minItems: 1,
                  items: { type: 'string', pattern: String.raw`^[^/*?{}\[\]!][^*?{}\[\]!]*$` },
                },
                keep: {
                  type: 'array',
                  minItems: 1,
                  items: { type: 'string', pattern: KEEP_PATTERN },
                },
                reason: { type: 'string', pattern: String.raw`\S` },
              },
              required: ['files', 'keep', 'reason'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      named:
        '`{{name}}` is a copy of a shared helper: use {{use}}. A copy that must stay goes in the `rogo/use-shared-primitives` allow-list in eslint.config.js, with its reason.',
      inlineErrorMessage:
        'Use `errorMessage({{value}})` from `@rogo/api-schemas/primitives` (with a fallback: `errorMessage({{value}}, fallback)`), not an inline `instanceof Error ? .message : …`.',
      createHash:
        "Use `sha256` / `shortDigest` from apps/api/src/shared/core/domain/content-digest.ts, not `createHash`. A `createHash` that must stay (a streamed digest, a raw-byte key, a sha1/md5 whose bytes are stored) is named in content-digest.ts's header and in the `rogo/use-shared-primitives` allow-list in eslint.config.js, with its reason.",
      headingRegex:
        'Read markdown headings with `headings` / `sectionRange` from `@rogo/api-schemas/primitives` (fences, closing `#` runs and CRLF handled once), not a heading regex.',
    },
  },
  create(context) {
    const source = context.sourceCode;
    const filename = `/${context.filename.replaceAll('\\', '/')}`;
    const options = context.options[0] ?? {};
    // What this file keeps: the allow entries naming it.
    const kept = new Set(
      (options.allow ?? [])
        .filter((entry) => entry.files.some((file) => filename.endsWith(`/${file}`)))
        .flatMap((entry) => entry.keep),
    );

    function report(node, messageId, key, data) {
      if (kept.has(key)) return;
      context.report({ node, messageId, data });
    }

    function checkName(id) {
      if (id?.type !== 'Identifier') return;
      const use = adviceFor(id.name);
      if (use !== null) report(id, 'named', id.name, { name: id.name, use });
    }

    const same = (a, b) => source.getText(unwrapChain(a)) === source.getText(unwrapChain(b));

    // `<value>.message` (or `<value>?.message`), with `<value>` the tested one.
    function isMessageOf(node, value) {
      const member = unwrapChain(node);
      return (
        member?.type === 'MemberExpression' &&
        !member.computed &&
        member.property.type === 'Identifier' &&
        member.property.name === 'message' &&
        same(member.object, value)
      );
    }

    // `String(<value>)`, `` `${<value>}` `` or a string literal: what a non-Error reads as.
    function isFallbackOf(node, value) {
      if (node.type === 'Literal' && typeof node.value === 'string') return true;
      if (
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'String' &&
        node.arguments.length === 1
      )
        return same(node.arguments[0], value);
      if (node.type === 'TemplateLiteral' && node.expressions.length === 1)
        return (
          node.quasis.every((quasi) => quasi.value.cooked === '') &&
          same(node.expressions[0], value)
        );
      return false;
    }

    // `RegExp('^#{1,6} ')` / `new RegExp(…)` with a string literal pattern.
    function checkRegExpCall(node) {
      const [pattern] = node.arguments;
      if (pattern?.type === 'Literal' && isHeadingSource(pattern.value))
        report(pattern, 'headingRegex', 'headingRegex');
    }

    // Local names `createHash` is imported under, from `crypto` / `node:crypto`.
    const hashNames = new Set(['createHash']);

    return {
      ImportDeclaration(node) {
        if (!CRYPTO_MODULES.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (
            specifier.type === 'ImportSpecifier' &&
            (specifier.imported.name ?? specifier.imported.value) === 'createHash'
          )
            hashNames.add(specifier.local.name);
        }
      },
      FunctionDeclaration(node) {
        checkName(node.id);
      },
      VariableDeclarator(node) {
        const init = node.init;
        if (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression')
          checkName(node.id);
      },
      ConditionalExpression(node) {
        const tested = errorTest(node.test);
        if (tested === null) return;
        const [message, fallback] = tested.negated
          ? [node.alternate, node.consequent]
          : [node.consequent, node.alternate];
        if (isMessageOf(message, tested.value) && isFallbackOf(fallback, tested.value))
          report(node, 'inlineErrorMessage', 'inlineErrorMessage', {
            value: source.getText(tested.value),
          });
      },
      CallExpression(node) {
        const callee = unwrapChain(node.callee);
        const isHash =
          (callee.type === 'Identifier' && hashNames.has(callee.name)) ||
          (callee.type === 'MemberExpression' &&
            !callee.computed &&
            callee.property.type === 'Identifier' &&
            callee.property.name === 'createHash');
        if (isHash) {
          report(node, 'createHash', 'createHash');
          return;
        }
        if (callee.type === 'Identifier' && callee.name === 'RegExp') checkRegExpCall(node);
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'RegExp')
          checkRegExpCall(node);
      },
      Literal(node) {
        if (node.regex && isHeadingSource(node.regex.pattern))
          report(node, 'headingRegex', 'headingRegex');
      },
    };
  },
};

export default rule;
