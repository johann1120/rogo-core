import type { ProductSubjectRef } from '@rogo/api-schemas';
import type { AttachmentOperation } from '../../src/product/core/domain/types.js';
import type { IAreaStore } from '../../src/product/core/ports/AreaStore.port.js';
import type { IFeatureLinkStore } from '../../src/product/core/ports/FeatureLinkStore.port.js';
import type { IFeatureStore } from '../../src/product/core/ports/FeatureStore.port.js';
import type { IIdeaStore } from '../../src/product/core/ports/IdeaStore.port.js';

export interface ProductStoresHarness {
  customerId: string;
  otherCustomerId: string;
  areas: IAreaStore;
  features: IFeatureStore;
  ideas: IIdeaStore;
  links: IFeatureLinkStore;
  seedContent(subject: ProductSubjectRef): Promise<void>;
  content(
    subject: ProductSubjectRef,
  ): Promise<{ description: string | null; revisions: string[]; notes: string[] }>;
  ops(): Promise<AttachmentOperation[]>;
  failNextCommit(): void;
  teardown?(): Promise<void>;
}
export type ProductStoresFactory = () => ProductStoresHarness | Promise<ProductStoresHarness>;
