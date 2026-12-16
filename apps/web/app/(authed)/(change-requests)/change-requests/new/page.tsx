import { type ProductTree, productTreeSchema } from '@rogo/api-schemas';
import { unstable_rethrow } from 'next/navigation';
import { env } from '@/env';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { auth0 } from '@/organization/lib/auth0';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { LoadError } from '@/shared/components/ui/load-error';
import { serverFetch } from '@/shared/lib/serverFetch';
import { CreateWork } from '@/work-tracking/features/create-work/CreateWork';

export default async function NewChangeRequest() {
  const { tenant, clients, error } = await getTenantState();
  if (error !== null) return <LoadError what="work creation" error={error} />;
  if (tenant === null)
    return (
      <EmptyState title="No customer selected" description="Add a customer under Org to begin." />
    );
  const { customerId } = tenant;
  const customer = clients
    .flatMap((client) => client.customers)
    .find((row) => row.id === customerId);
  const productId = tenant.productId ?? customer?.products[0]?.id;
  if (productId === undefined)
    return <EmptyState title="No product yet" description="Add a product under Org to begin." />;
  let tree: ProductTree;
  try {
    const reply = await serverFetch<{ data: unknown }>(
      `/api/product/tree?${new URLSearchParams({ customerId, productId })}`,
    );
    tree = productTreeSchema.parse(reply.data);
    if (tree.customerId !== customerId || tree.product.id !== productId)
      throw new Error('The returned areas do not belong to the selected product.');
  } catch (error_) {
    unstable_rethrow(error_);
    return <LoadError what="work creation" error={error_} />;
  }
  const session = env.authBypass ? null : await auth0.getSession();
  const me = env.authBypass ? 'dev-bypass@local' : (session?.user.email ?? '');
  return <CreateWork key={`${customerId}:${productId}`} tenant={tenant} tree={tree} me={me} />;
}
