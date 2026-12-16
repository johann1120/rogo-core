import { PrismaAreaMappings } from '../../src/product/infrastructure/data/prisma/PrismaAreaMappings.js';
import { PrismaAreaStore } from '../../src/product/infrastructure/data/prisma/PrismaAreaStore.js';
import { describeAreaMappingsContract } from './AreaMappings.contract.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeAreaMappingsContract('Prisma client stub', () => {
  const stub = productPrismaStub();
  return {
    mappings: new PrismaAreaMappings(stub.db),
    areas: new PrismaAreaStore(stub.db),
    failNextCommit: () => {
      stub.failNextCommit();
    },
  };
});
