import { defineSetting } from './setting.js';

// Customer scope applies one depth to every product; participating repositories are selected per
// product. Product's writer validates the newly enforced projection before saving an override.
export const PRODUCT_AREA_SYNC_DEPTH = defineSetting({
  key: 'product-subjects.areaSyncDepth',
  owner: 'product-subjects',
  kind: 'integer',
  description:
    'Product area levels synchronized with repository functional areas. Zero disconnects all mappings. Roots are level 1. Increasing this requires all newly enforced areas to have published mappings.',
  default: 2,
  min: 0,
  scopes: ['customer'],
  effect: 'live',
  ownWriter: true,
});
