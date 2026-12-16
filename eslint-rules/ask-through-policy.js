// Ask routing and effective evidence limits each have one owner. Consumers may
// read the resolved view, but cannot build competing resolvers or adjust limits.
const root = 'apps/api/src/';
const budgetOwner = 'agent-execution/core/domain/execution-budget.ts';
const policyOwner = 'models/core/ask/AskPolicyService.ts';
const composition = 'models/core/ask/ask.ts';
const preparation = 'models/core/ask/evidence-execution.ts';
const fields = new Set([
  'hardLimit',
  'substantiveLimit',
  'repairLimit',
  'softLimit',
  'toolCallLimit',
  'responseByteLimit',
  'inputByteLimit',
  'contextTokens',
]);
const property = (node) =>
  node?.type === 'MemberExpression' && !node.computed ? node.property.name : undefined;
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      policy:
        'Read Ask selection and capabilities through getAskPolicy(); the declaration and resolver have one owner.',
      budget:
        'Consume the resolved evidence budget unchanged; effective limit arithmetic belongs to execution-budget.ts.',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    const file = filename.slice(filename.indexOf(root) + root.length);
    const aliases = new Map();
    const budgetNames = new Set();
    const report = (node, messageId) => context.report({ node, messageId });
    const budgetValue = (node) =>
      fields.has(property(node)) || (node?.type === 'Identifier' && budgetNames.has(node.name));
    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        const source = node.source.value;
        for (const item of node.specifiers) {
          if (item.type !== 'ImportSpecifier' || item.importKind === 'type') continue;
          const name = item.imported.name;
          aliases.set(item.local.name, name);
          if (
            /\/declarations(?:\.js)?$/.test(source) &&
            ['askDeclaration', 'ASK_DECLARATIONS'].includes(name) &&
            ![policyOwner, 'models/core/ask/purposes.ts'].includes(file)
          )
            report(item, 'policy');
          if (
            /\/AskPolicyService(?:\.js)?$/.test(source) &&
            name === 'AskPolicyService' &&
            file !== composition
          )
            report(item, 'policy');
          if (
            /\/execution-budget(?:\.js)?$/.test(source) &&
            ['resolveEvidenceBudget', 'evidenceDeadlineMs'].includes(name) &&
            file !== preparation
          )
            report(item, 'budget');
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && budgetValue(node.init)) budgetNames.add(node.id.name);
        if (node.id.type === 'ObjectPattern')
          for (const p of node.id.properties) {
            if (p.type === 'Property' && fields.has(p.key.name) && p.value.type === 'Identifier')
              budgetNames.add(p.value.name);
          }
      },
      MemberExpression(node) {
        if (file === policyOwner) return;
        const target = node.object;
        if (
          target.type === 'CallExpression' &&
          target.callee.type === 'Identifier' &&
          aliases.get(target.callee.name) === 'askPurpose' &&
          ['model', 'needsTools'].includes(property(node))
        )
          report(node, 'policy');
      },
      Property(node) {
        if (
          file !== budgetOwner &&
          fields.has(node.key.name) &&
          ['Literal', 'BinaryExpression'].includes(node.value.type)
        )
          report(node, 'budget');
      },
      BinaryExpression(node) {
        if (
          file !== budgetOwner &&
          ['+', '-', '*', '/', '%', '**'].includes(node.operator) &&
          (budgetValue(node.left) || budgetValue(node.right))
        )
          report(node, 'budget');
      },
      AssignmentExpression(node) {
        if (file !== budgetOwner && budgetValue(node.left)) report(node, 'budget');
      },
      UpdateExpression(node) {
        if (file !== budgetOwner && budgetValue(node.argument)) report(node, 'budget');
      },
    };
  },
};
