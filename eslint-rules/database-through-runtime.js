const factory = (source, item) => {
  if (item.importKind === 'type') return false;
  if (source === 'pg') return item.type !== 'ImportSpecifier' || item.imported.name === 'Pool';
  if (source === '@prisma/client')
    return item.type === 'ImportNamespaceSpecifier' || item.imported?.name === 'PrismaClient';
  return source === '@prisma/adapter-pg';
};
const OWNERS = [
  'shared/infrastructure/data/prisma/DatabaseRuntime.ts',
  'shared/infrastructure/data/prisma/SafePrismaPg.ts',
  // Public query-codec facade owns no connections; runtime still owns its client.
  'shared/infrastructure/data/prisma/TransactionSqlClient.ts',
];
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      owner: 'Construct production database clients and pools only through DatabaseRuntime.',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if (!filename.includes('/apps/api/src/')) return {};
    if (OWNERS.some((owner) => filename.endsWith(`/apps/api/src/${owner}`))) return {};
    const report = (node) => context.report({ node, messageId: 'owner' });

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        for (const item of node.specifiers) if (factory(node.source.value, item)) report(item);
      },
      ImportExpression(node) {
        if (['pg', '@prisma/client', '@prisma/adapter-pg'].includes(node.source.value))
          report(node);
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type' || !node.source) return;
        for (const item of node.specifiers)
          if (
            item.exportKind !== 'type' &&
            factory(node.source.value, { type: 'ImportSpecifier', imported: item.local })
          )
            report(item);
      },
      ExportAllDeclaration(node) {
        if (
          node.exportKind !== 'type' &&
          ['pg', '@prisma/client', '@prisma/adapter-pg'].includes(node.source.value)
        )
          report(node);
      },
    };
  },
};
