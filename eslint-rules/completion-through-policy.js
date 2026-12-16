// Semantic completion consumers select exact inputs and delegate eligibility to the shared owner.
// eslint.config.js bounds this rule to those consumers, leaving history readers and domain checks out.
function keyOf(node) {
  if (node.type !== 'MemberExpression') return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  return node.property.type === 'Literal' ? node.property.value : null;
}

function namedFunction(node) {
  if (node.type === 'FunctionDeclaration') return node.id?.name;
  if (
    (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') &&
    node.parent?.type === 'VariableDeclarator'
  )
    return node.parent.id.name;
}

const recency = new Set(['latestOutput', 'latestOutputsPerPhase', 'latestSuccessfulAttempt']);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Completion consumers use exact references and the shared assessment.' },
    schema: [
      {
        type: 'object',
        properties: {
          legacy: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                file: { type: 'string', minLength: 1 },
                function: { type: 'string', minLength: 1 },
                reason: { type: 'string', pattern: String.raw`\S` },
              },
              required: ['file', 'function', 'reason'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      recency:
        'Completion inputs come from accepted record references, never `{{method}}`. An older definition belongs in a named legacy function with a documented exception.',
      decision:
        'Completion eligibility belongs to the shared assessment and its declared source adapter; do not derive it again from check booleans or step statuses.',
    },
  },
  create(context) {
    const filename = `/${context.filename.replaceAll('\\', '/')}`;
    const legacy = (context.options[0]?.legacy ?? []).filter((entry) =>
      filename.endsWith(`/${entry.file}`),
    );
    function permitted(node) {
      for (
        let parent = node.parent;
        parent !== null && parent !== undefined;
        parent = parent.parent
      ) {
        if (legacy.some((entry) => entry.function === namedFunction(parent))) return true;
      }
      return false;
    }
    function contains(node, predicate) {
      if (predicate(node)) return true;
      return (context.sourceCode.visitorKeys[node.type] ?? []).some((key) => {
        // eslint-disable-next-line security/detect-object-injection -- keys come only from ESLint's AST visitor schema
        const child = node[key];
        return Array.isArray(child)
          ? child.some((entry) => entry !== null && contains(entry, predicate))
          : child != null && contains(child, predicate);
      });
    }
    return {
      MemberExpression(node) {
        const method = keyOf(node);
        if (recency.has(method) && !permitted(node))
          context.report({ node, messageId: 'recency', data: { method } });
      },
      ObjectPattern(node) {
        if (permitted(node)) return;
        for (const property of node.properties) {
          if (property.type !== 'Property') continue;
          const method =
            property.key.type === 'Identifier' ? property.key.name : property.key.value;
          if (recency.has(method))
            context.report({ node: property, messageId: 'recency', data: { method } });
        }
      },
      CallExpression(node) {
        if (!['every', 'some'].includes(keyOf(node.callee)) || permitted(node)) return;
        const predicate = node.arguments[0];
        if (
          predicate?.type !== 'ArrowFunctionExpression' &&
          predicate?.type !== 'FunctionExpression'
        )
          return;
        const checkBoolean = contains(predicate, (entry) => keyOf(entry) === 'ok');
        const stepStatus =
          contains(predicate, (entry) => keyOf(entry) === 'status') &&
          contains(
            predicate,
            (entry) => entry.type === 'Literal' && ['done', 'blocked'].includes(entry.value),
          );
        if (checkBoolean || stepStatus) context.report({ node, messageId: 'decision' });
      },
    };
  },
};
