import type {
  CascadeCounts,
  Client,
  Customer,
  Product,
  Project,
  Repository,
} from '@rogo/api-schemas';
import { EntityPill } from '@/organization/components/org/EntityPill';
import { RepositoryGitSettings } from '@/organization/components/org/RepositoryGitSettings';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { serverFetch } from '@/shared/lib/serverFetch';

interface ListEnvelope<T> {
  data: T[];
  nextCursor: string | null;
}
interface DataEnvelope<T> {
  data: T;
}

interface RepoNode {
  project: Project;
  repositories: Repository[];
}
interface ProductNode {
  product: Product;
  projects: RepoNode[];
}
interface CustomerNode {
  customer: Customer;
  products: ProductNode[];
}
interface ClientNodeData {
  client: Client;
  customers: CustomerNode[];
}

async function loadRepoNode(project: Project): Promise<RepoNode> {
  const repos = await serverFetch<ListEnvelope<Repository>>(
    `/api/projects/${project.id}/repositories`,
  );
  return { project, repositories: repos.data };
}

async function loadProductNode(product: Product): Promise<ProductNode> {
  const projects = await serverFetch<ListEnvelope<Project>>(`/api/products/${product.id}/projects`);
  const projectNodes = await Promise.all(projects.data.map((p) => loadRepoNode(p)));
  return { product, projects: projectNodes };
}

async function loadCustomerNode(customer: Customer): Promise<CustomerNode> {
  const products = await serverFetch<ListEnvelope<Product>>(
    `/api/customers/${customer.id}/products`,
  );
  const productNodes = await Promise.all(products.data.map((p) => loadProductNode(p)));
  return { customer, products: productNodes };
}

async function loadClientNode(client: Client): Promise<ClientNodeData> {
  const customers = await serverFetch<ListEnvelope<Customer>>(
    `/api/clients/${client.id}/customers`,
  );
  const customerNodes = await Promise.all(customers.data.map((c) => loadCustomerNode(c)));
  return { client, customers: customerNodes };
}

export default async function OrgPage() {
  const clientsRes = await serverFetch<ListEnvelope<Client>>('/api/clients');
  const tree = await Promise.all(clientsRes.data.map((c) => loadClientNode(c)));

  return (
    <AdminPage
      title="Organisation"
      purpose="Clients, their customers, products and projects, and the repositories under them."
    >
      <div className="space-y-6">
        {tree.map(({ client, customers }) => (
          <ClientSection key={client.id} client={client} customers={customers} />
        ))}
      </div>
    </AdminPage>
  );
}

interface ClientSectionProps {
  readonly client: Client;
  readonly customers: readonly CustomerNode[];
}

async function ClientSection({ client, customers }: ClientSectionProps) {
  const preview = await serverFetch<DataEnvelope<CascadeCounts>>(
    `/api/clients/${client.id}/delete-preview`,
  );

  return (
    <section className="rounded-lg border p-4">
      <header className="flex items-baseline justify-between mb-3">
        <h2 className="text-lg font-semibold">
          <EntityPill kind="client" /> {client.name}
        </h2>
        <span className="text-xs text-muted-foreground">
          delete would cascade: {summarise(preview.data)}
        </span>
      </header>
      <ul className="space-y-3 pl-4 border-l border-border">
        {customers.map((c) => (
          <CustomerRow key={c.customer.id} node={c} />
        ))}
      </ul>
    </section>
  );
}

function CustomerRow({ node }: { readonly node: CustomerNode }) {
  return (
    <li>
      <div className="font-medium">
        <EntityPill kind="customer" /> {node.customer.name}
      </div>
      <ul className="space-y-2 pl-4 mt-1 border-l border-border">
        {node.products.map((p) => (
          <ProductRow key={p.product.id} node={p} />
        ))}
      </ul>
    </li>
  );
}

function ProductRow({ node }: { readonly node: ProductNode }) {
  return (
    <li>
      <div>
        <EntityPill kind="product" /> {node.product.name}
      </div>
      <ul className="space-y-1 pl-4 mt-1 border-l border-border">
        {node.projects.map((p) => (
          <ProjectRow key={p.project.id} node={p} />
        ))}
      </ul>
    </li>
  );
}

function ProjectRow({ node }: { readonly node: RepoNode }) {
  return (
    <li>
      <div>
        <EntityPill kind="project" /> {node.project.name}
      </div>
      <ul className="pl-4 mt-1 text-sm border-l border-border">
        {node.repositories.map((repo) => (
          <li key={repo.id} className="py-0.5">
            <EntityPill kind="repository" /> {repo.name}{' '}
            <span className="text-muted-foreground text-xs">
              (merges into {repo.defaultBranch})
            </span>{' '}
            <RepositoryGitSettings repositoryId={repo.id} repositoryName={repo.name} />
          </li>
        ))}
      </ul>
    </li>
  );
}

function summarise(counts: CascadeCounts): string {
  const parts: string[] = [];
  if (counts.customers !== undefined) parts.push(`${String(counts.customers)} customers`);
  if (counts.products !== undefined) parts.push(`${String(counts.products)} products`);
  if (counts.projects !== undefined) parts.push(`${String(counts.projects)} projects`);
  if (counts.repositories !== undefined) {
    parts.push(`${String(counts.repositories)} repositories`);
  }
  if (counts.activityAgents !== undefined && counts.activityAgents > 0) {
    parts.push(`${String(counts.activityAgents)} scoped assignments`);
  }
  return parts.length > 0 ? parts.join(', ') : 'no descendants';
}
