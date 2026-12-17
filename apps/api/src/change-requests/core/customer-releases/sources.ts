import type { CustomerReleaseSource } from './CustomerReleases.js';

export const OPERATOR_RELEASE_SOURCE: CustomerReleaseSource = {
  id: 'operator',
  label: 'Marked by a Delivery operator',
};

export const GITHUB_RELEASE_SOURCE: CustomerReleaseSource = {
  id: 'github',
  label: 'Successful GitHub deployment',
};
