// Where a project sits in the customer's org: `product › project`
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2). The
// product is named only when the customer has more than one, since with one
// it says nothing. A project id the customer no longer has reads "removed
// project" (decision 12): it stays on the work item, marked, until the
// operator removes it.
//
// Pure: the customer's products (`/api/work-items/choices`) come in as a prop, and the
// path is looked up during render.

import type { ChoiceProduct, ChoiceProject } from '@rogo/api-schemas';

import { cn } from '@/shared/lib/utils';

interface Found {
  readonly product: ChoiceProduct;
  readonly project: ChoiceProject;
}

function findProject(products: readonly ChoiceProduct[], projectId: string): Found | undefined {
  for (const product of products) {
    const project = product.projects.find((p) => p.id === projectId);
    if (project !== undefined) return { product, project };
  }
  return undefined;
}

function pathText(products: readonly ChoiceProduct[], projectId: string): string {
  const found = findProject(products, projectId);
  return found === undefined ? 'removed project' : `${found.product.name} › ${found.project.name}`;
}

export function OrgPath({
  products,
  projectId,
  className,
}: {
  /** The customer's products, each with its projects. */
  readonly products: readonly ChoiceProduct[];
  readonly projectId: string;
  readonly className?: string;
}) {
  const found = findProject(products, projectId);
  if (found === undefined) {
    return (
      <span
        className={cn('whitespace-nowrap text-warning', className)}
        title="No longer in the customer's org. It stays here until you remove it."
      >
        removed project
      </span>
    );
  }
  const showProduct = products.length > 1;
  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-baseline gap-1 overflow-hidden text-ellipsis whitespace-nowrap',
        className,
      )}
      title={`${found.product.name} › ${found.project.name}`}
    >
      {showProduct ? (
        <>
          <span className="text-muted-foreground">{found.product.name}</span>
          <span aria-hidden="true" className="text-muted-foreground/70">
            ›
          </span>
        </>
      ) : null}
      <span>{found.project.name}</span>
    </span>
  );
}

export function OrgPaths({
  products,
  projectIds,
  compact = false,
  className,
}: {
  readonly products: readonly ChoiceProduct[];
  readonly projectIds: readonly string[];
  /** One line for a list cell: the first path and "+n" for the rest, all of them on hover. */
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const [first] = projectIds;
  if (first === undefined) {
    return <span className={cn('text-muted-foreground', className)}>—</span>;
  }
  if (compact) {
    const rest = projectIds.length - 1;
    return (
      <span
        className={cn('inline-flex min-w-0 items-center gap-1', className)}
        title={rest > 0 ? projectIds.map((id) => pathText(products, id)).join(', ') : undefined}
      >
        <OrgPath products={products} projectId={first} />
        {rest > 0 ? <span className="text-xs text-muted-foreground">+{String(rest)}</span> : null}
      </span>
    );
  }
  return (
    <span className={cn('inline-flex min-w-0 flex-wrap gap-x-3 gap-y-1', className)}>
      {projectIds.map((id) => (
        <OrgPath key={id} products={products} projectId={id} />
      ))}
    </span>
  );
}
