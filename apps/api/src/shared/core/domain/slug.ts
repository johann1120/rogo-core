// Filesystem-safe slugs for composing human-readable clone paths from org
// names (P-repo-folder-hierarchy). The operation is `primitives`' `slug`
// (_plans/one-citation-reader-and-shared-helpers.md, 6.6): lowercase,
// non-alphanumeric runs collapse to a single '-', no leading/trailing '-'.

import { slug } from '@rogo/api-schemas/primitives';

// A name with no alphanumerics would slug to '' and produce an empty path
// segment — it falls back to `unnamed` so the path stays well-formed. Stored
// clone paths are built from this, so its bytes never change.
export function slugify(name: string): string {
  return slug(name, { fallback: 'unnamed' });
}

// Relative clone root for a repo, under DATA_DIR. Mirrors the org tree by
// customer → product → repo (Project is intentionally omitted from the path):
//   <customer>/<product>/_repos/<repo>
export function composeClonePath(customer: string, product: string, repo: string): string {
  return `${slugify(customer)}/${slugify(product)}/_repos/${slugify(repo)}`;
}
