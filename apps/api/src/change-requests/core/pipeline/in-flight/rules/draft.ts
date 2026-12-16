// Rule 8: a draft is queued. Whether its turn has come is work items' (they
// alone know what it comes after); the in-flight composition raises it to
// yours or stuck from that (decision 2). PipelineView reads no link.

import type { Rule } from './rule.js';

export const draft: Rule = ({ cr }) =>
  cr.status === 'draft' ? { state: 'queued', attention: null, since: cr.createdAt } : null;
