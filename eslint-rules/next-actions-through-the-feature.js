// `rogo/next-actions-through-the-feature` — what can be done with a thing that waits is answered by
// the next-actions feature alone (_docs/features/next-actions.md, _plans/next-actions.md 1.6). Code
// outside it that builds an action list or a next-action sentence from a subject's state is a
// second answer, and two answers are how CR-21's five surfaces disagreed.
//
// What the rule reports:
//
//   - A per-surface action type named in a type position (`InFlightAction[]`, `CrNextAction`,
//     `DispatchSuggestion`, …): the shapes the feature's `ActionOffer` replaces. Building or
//     returning one is building an action list.
//   - An object literal's `nextAction` property: a next-action sentence — unless its value is the
//     feature's view (a call of a function imported from a `next-actions/` module) or one already
//     built, carried on (`x.nextAction`).
//   - A read of what a park allows, `<x>.allowedInputs.includes(…)` (or `.some` / `.filter` /
//     `.indexOf`): deciding what is possible from a subject's state.
//
// Which files it sees (not the feature's own folders, not specs or test helpers) is
// eslint.config.js's business. A producer that stays until its phase switches it is listed in the
// rule's `allow` option by file, with the phase and why (`{ file, phase, reason }`); an entry with
// no reason or no phase is a config error. Phase 8 emptied the list; the option stays for the next
// subject's switch.

const DEFAULT_TYPES = ['InFlightAction', 'CrNextAction', 'DispatchSuggestion'];
// The last name of a type reference (`A`, `x.A`), or null.
function typeName(name) {
  if (name?.type === 'Identifier') return name.name;
  if (name?.type === 'TSQualifiedName') return name.right.name;
  return null;
}

// An object property's static key, or null.
function keyOf(node) {
  if (node.key.type === 'Identifier' && !node.computed) return node.key.name;
  if (node.key.type === 'Literal') return node.key.value;
  return null;
}

const ARRAY_READS = new Set(['includes', 'some', 'filter', 'indexOf', 'every', 'find']);

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Build actions and next-action sentences only through the next-actions feature; read a park's allowed inputs only in its subject.",
    },
    schema: [
      {
        type: 'object',
        properties: {
          types: { type: 'array', items: { type: 'string' } },
          allow: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                file: { type: 'string', minLength: 1 },
                phase: { type: 'string', minLength: 1 },
                reason: { type: 'string', minLength: 1 },
              },
              required: ['file', 'phase', 'reason'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      actionType:
        '{{name}} is a per-surface action list; offer it through the next-actions feature (ActionOffer).',
      nextAction:
        'A next-action sentence is the next-actions feature’s; take the primary offer instead.',
      allowedInputs:
        "What a park allows is its subject's policy (change-requests/core/next-actions); read its offers.",
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const types = new Set(options.types ?? DEFAULT_TYPES);
    const filename = context.filename.replaceAll('\\', '/');
    const allowed = (options.allow ?? []).some((entry) => filename.endsWith(entry.file));
    if (allowed) return {};
    // The local names imported from a next-actions module: a call of one is the feature's view.
    const views = new Set();
    const isView = (value) =>
      (value?.type === 'CallExpression' &&
        value.callee.type === 'Identifier' &&
        views.has(value.callee.name)) ||
      (value?.type === 'MemberExpression' &&
        !value.computed &&
        value.property.type === 'Identifier' &&
        value.property.name === 'nextAction');
    return {
      ImportDeclaration(node) {
        if (typeof node.source.value !== 'string' || !node.source.value.includes('next-actions/'))
          return;
        for (const specifier of node.specifiers)
          if (specifier.type === 'ImportSpecifier') views.add(specifier.local.name);
      },
      TSTypeReference(node) {
        const name = typeName(node.typeName);
        if (name !== null && types.has(name))
          context.report({ node, messageId: 'actionType', data: { name } });
      },
      // `import('…').CrNextAction`
      TSImportType(node) {
        const name = typeName(node.qualifier);
        if (name !== null && types.has(name))
          context.report({ node, messageId: 'actionType', data: { name } });
      },
      Property(node) {
        if (node.parent.type !== 'ObjectExpression') return;
        const key = keyOf(node);
        if (key === 'nextAction' && !isView(node.value))
          context.report({ node, messageId: 'nextAction' });
      },
      MemberExpression(node) {
        const property = node.property;
        if (node.computed || property.type !== 'Identifier' || property.name !== 'allowedInputs')
          return;
        const parent = node.parent;
        if (
          parent?.type === 'MemberExpression' &&
          parent.object === node &&
          parent.property.type === 'Identifier' &&
          ARRAY_READS.has(parent.property.name) &&
          parent.parent?.type === 'CallExpression'
        )
          context.report({ node, messageId: 'allowedInputs' });
      },
    };
  },
};

export default rule;
