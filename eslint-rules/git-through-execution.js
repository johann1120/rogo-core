// Factories and raw starts share the process-wide Git execution owner. Test
// fixtures are excluded by config; production adapters have no escape list.
const OWNERS = [
  'apps/api/src/shared/infrastructure/git/GitExecution.ts',
  'apps/api/src/shared/infrastructure/git/GitProcess.ts',
];
const literalValue = (node, constants) => {
  if (node?.type === 'Literal') return node.value;
  if (node?.type === 'Identifier') return constants.get(node.name);
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked;
};
const factoryModule = (source) =>
  source === 'simple-git' ||
  (typeof source === 'string' && /\/Git(?:Execution|Admission)(?:\.js)?$/.test(source));

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Application Git launches use the shared GitExecution owner.' },
    schema: [],
    messages: {
      factory:
        'Construct Git clients only through the injected GitExecutionClient; standalone scripts use processGitExecution.',
      launch:
        'Start Git through GitExecutionClient.execute/execFile so all adapters share admission, cancellation and observations.',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if (OWNERS.some((owner) => filename.endsWith(`/${owner}`) || filename === owner)) return {};
    const constants = new Map();
    const report = (node, messageId) => context.report({ node, messageId });
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (node.importKind === 'type') return;
        for (const item of node.specifiers) {
          if (item.importKind === 'type') continue;
          if (source === 'simple-git') {
            if (
              item.type !== 'ImportSpecifier' ||
              ['simpleGit', 'gitP'].includes(item.imported.name)
            )
              report(item, 'factory');
          } else if (
            (/\/GitExecution(?:\.js)?$/.test(source) && item.imported?.name === 'GitExecution') ||
            (/\/GitAdmission(?:\.js)?$/.test(source) && item.imported?.name === 'GitAdmission')
          )
            report(item, 'factory');
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier')
          constants.set(node.id.name, literalValue(node.init, constants));
      },
      ImportExpression(node) {
        if (factoryModule(literalValue(node.source, constants))) report(node, 'factory');
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== 'type' && factoryModule(node.source.value)) report(node, 'factory');
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type' || node.source === null) return;
        for (const item of node.specifiers) {
          if (item.exportKind === 'type') continue;
          if (
            (node.source.value === 'simple-git' &&
              ['simpleGit', 'gitP'].includes(item.local.name)) ||
            (factoryModule(node.source.value) &&
              ['GitExecution', 'GitAdmission'].includes(item.local.name))
          )
            report(item, 'factory');
        }
      },
      CallExpression(node) {
        const name =
          node.callee.type === 'Identifier' ? node.callee.name : node.callee.property?.name;
        const binary = literalValue(node.arguments[0], constants);
        if (name === 'require' && factoryModule(binary)) report(node, 'factory');
        if (
          typeof binary === 'string' &&
          (binary === 'git' || binary.startsWith('git ') || binary.endsWith('/git')) &&
          /^(?:spawn|exec|run|execute|verificationProcess)/i.test(name ?? '')
        )
          report(node, 'launch');
      },
    };
  },
};
