import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type { Area } from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type { ProductScope } from '../AreaMappings.port.js';
import type {
  AreaSyncCommand,
  AreaSyncOperation,
  IAreaSynchronizationStore,
} from '../AreaSynchronizationStore.port.js';

export class InMemoryAreaSynchronizationStore implements IAreaSynchronizationStore {
  readonly operations = new Map<string, AreaSyncOperation>();
  private readonly tails = new Map<string, Promise<unknown>>();
  exclusive<T>(customerId: string, action: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(customerId) ?? Promise.resolve()).then(action);
    this.tails.set(
      customerId,
      next.catch(() => null),
    );
    return next;
  }
  async reserve(
    productId: string,
    command: AreaSyncCommand,
    basis?: Area,
  ): Promise<AreaSyncOperation> {
    const { customerId, opId } = command.input;
    const key = `${customerId}:${opId}`;
    const digest = sha256(canonicalJson({ productId, command }));
    const prior = this.operations.get(key);
    if (prior !== undefined) {
      if (prior.digest !== digest)
        throw new ProductError('OP_MISMATCH', 'Operation id was used with another area command');
      return structuredClone(prior);
    }
    const operation: AreaSyncOperation = {
      customerId,
      opId,
      productId,
      command: structuredClone(command),
      digest,
      status: 'pending',
      areaId: null,
      basis: basis === undefined ? null : structuredClone(basis),
      answer: null,
      error: null,
      updatedAt: new Date().toISOString(),
    };
    this.operations.set(key, structuredClone(operation));
    return operation;
  }
  get(customerId: string, opId: string): Promise<AreaSyncOperation | null> {
    return Promise.resolve(structuredClone(this.operations.get(`${customerId}:${opId}`) ?? null));
  }
  save(operation: AreaSyncOperation): Promise<void> {
    const key = `${operation.customerId}:${operation.opId}`;
    if (this.operations.get(key)?.digest !== operation.digest)
      return Promise.reject(new ProductError('OP_MISMATCH', 'Area operation changed'));
    this.operations.set(
      key,
      structuredClone({ ...operation, updatedAt: new Date().toISOString() }),
    );
    return Promise.resolve();
  }
  list(scope?: ProductScope): Promise<AreaSyncOperation[]> {
    return Promise.resolve(
      structuredClone(
        [...this.operations.values()].filter(
          (row) =>
            scope === undefined ||
            (row.customerId === scope.customerId && row.productId === scope.productId),
        ),
      ),
    );
  }
}
