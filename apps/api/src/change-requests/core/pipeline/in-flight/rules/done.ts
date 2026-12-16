// Rule 11: completed — merged, or with its PR open (`done` says which).

import type { Rule } from './rule.js';

export const done: Rule = ({ cr }) =>
  cr.status === 'completed'
    ? { state: 'done', attention: null, since: cr.completedAt ?? cr.createdAt }
    : null;
