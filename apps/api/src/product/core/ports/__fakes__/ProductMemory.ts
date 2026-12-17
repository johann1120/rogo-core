import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type {
  Area,
  AttachmentOperation,
  Description,
  DescriptionRevision,
  Feature,
  FeatureLink,
  Idea,
  Note,
  ProductReceipt,
  ProductWorkLink,
  ProductWrite,
} from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type { ProductAreaMapping } from '../AreaMappings.port.js';

export interface ProductMemoryState {
  areas: Map<string, Area>;
  features: Map<string, Feature>;
  ideas: Map<string, Idea>;
  descriptions: Map<string, Description>;
  revisions: Map<string, DescriptionRevision>;
  notes: Map<string, Note>;
  links: Map<string, FeatureLink>;
  productWork: Map<string, ProductWorkLink>;
  areaMappings: Map<string, ProductAreaMapping>;
  productRepositories: Map<string, string[]>;
  receipts: Map<string, ProductReceipt>;
  attachmentOps: Map<string, AttachmentOperation>;
}
export class ProductMemory {
  state: ProductMemoryState = {
    areas: new Map(),
    features: new Map(),
    ideas: new Map(),
    descriptions: new Map(),
    revisions: new Map(),
    notes: new Map(),
    links: new Map(),
    productWork: new Map(),
    areaMappings: new Map(),
    productRepositories: new Map(),
    receipts: new Map(),
    attachmentOps: new Map(),
  };
  private tail: Promise<unknown> = Promise.resolve();
  // Fault injection happens before commit and rolls the whole command back.
  beforeCommit: (() => void) | undefined;
  exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.tail.then(action);
    this.tail = result.catch(() => null);
    return result;
  }
  write<T>(
    command: string,
    input: ProductWrite,
    change: () => T | Promise<T>,
    commit?: () => void,
  ): Promise<T> {
    const result = this.tail.then(async () => {
      const key = `${input.customerId}:${input.opId}`;
      const digest = sha256(canonicalJson({ command, input }));
      const receipt = this.state.receipts.get(key);
      if (receipt !== undefined) {
        if (receipt.payloadDigest !== digest)
          throw new ProductError('OP_MISMATCH', 'Operation id was used with another payload');
        return structuredClone(receipt.answer) as T;
      }
      const prior = structuredClone(this.state);
      try {
        const answer = await change();
        this.beforeCommit?.();
        commit?.();
        this.state.receipts.set(key, {
          customerId: input.customerId,
          opId: input.opId,
          command,
          payloadDigest: digest,
          answer: structuredClone(answer),
          createdAt: new Date().toISOString(),
        });
        return structuredClone(answer);
      } catch (error) {
        this.state = prior;
        throw error;
      }
    });
    this.tail = result.catch(() => null);
    return result;
  }
}
