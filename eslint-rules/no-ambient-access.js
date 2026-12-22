const CONTEXT_OWNERS = new Map([
  ['logger.ts', 'The run ids every log line carries.'],
  ['shared/infrastructure/sweeps/SweepExecution.ts', 'The sweep a failure is noted on.'],
  [
    'change-requests/infrastructure/temporal/activities/_correlation.ts',
    'The run ids of a Temporal activity.',
  ],
]);
const MODULES = new Set(['node:async_hooks', 'async_hooks']);
const named = (node) =>
  node?.type === 'Literal' && typeof node.value === 'string' && MODULES.has(node.value);
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Access is checked on an explicit Viewer; no module keeps who is calling in an ambient context.',
    },
    schema: [],
    messages: {
      ambient:
        'Pass the Viewer (`shared/core/domain/access-scope.ts`) to the check or the read; `node:async_hooks` is only for the run ids of a log line and a sweep (eslint-rules/no-ambient-access.js lists its owners).',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if ([...CONTEXT_OWNERS.keys()].some((path) => filename.endsWith(`/apps/api/src/${path}`)))
      return {};
    const refuse = (node) => {
      context.report({ node, messageId: 'ambient' });
    };
    return {
      ImportDeclaration(node) {
        if (named(node.source)) refuse(node);
      },
      ExportNamedDeclaration(node) {
        if (named(node.source)) refuse(node);
      },
      ExportAllDeclaration(node) {
        if (named(node.source)) refuse(node);
      },
      ImportExpression(node) {
        if (named(node.source)) refuse(node);
      },
      CallExpression(node) {
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          named(node.arguments[0])
        )
          refuse(node);
      },
    };
  },
};
