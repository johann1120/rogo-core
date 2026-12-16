import { FakeBlobStore } from '../../src/shared/core/ports/__fakes__/FakeBlobStore.js';
import { describeBlobStoreContract } from './BlobStore.contract.js';

describeBlobStoreContract('FakeBlobStore', () => {
  const blobs = new FakeBlobStore();
  return Promise.resolve({
    blobs,
    transaction: <T>(run: Parameters<typeof blobs.transaction<T>>[0]) => blobs.transaction(run),
  });
});
