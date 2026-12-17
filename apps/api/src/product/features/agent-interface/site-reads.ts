import { z } from 'zod';
import type {
  SiteAskPlace,
  SiteAskRead,
  SiteAskReader,
  SiteAskReads,
  SiteAskStart,
  SiteAskSubject,
} from '../../../agent-execution/core/assist/site-ask-reads.js';
import { SiteAskNotFound } from '../../../agent-execution/core/assist/site-ask-reads.js';
import { getRequestProgress } from '../../../dispatch/core/ports/RequestProgress.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { getSiteRequests } from '../../core/site/site-requests.js';
import { getProductReadService } from '../../core/subjects/ProductReadService.js';

const product = { productId: z.uuid().describe('The product, as site_place names it.') };
const request = { ...product, requestId: z.uuid().describe('A request id from site_requests.') };
const productInput = z.object(product);
const requestInput = z.object(request);

function found<T>(value: T | null): T {
  if (value === null) throw new SiteAskNotFound();
  return value;
}

function read<S extends z.ZodObject>(
  name: string,
  description: string,
  schema: S,
  run: (reader: SiteAskReader, input: z.infer<S>) => Promise<unknown>,
): SiteAskRead {
  return {
    name,
    description,
    inputSchema: schema.shape,
    run: (reader, input) => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new SiteAskNotFound();
      return run(reader, parsed.data);
    },
  };
}

const READS: readonly SiteAskRead[] = [
  read(
    'site_place',
    'The product the person is in and the projects of it they can see, each with its id and name.',
    productInput,
    async (reader, { productId }) => {
      const { place } = await reader.seen(productId);
      const products = await getOrgDirectory().products(place.customerId);
      const entry = found(products.find((candidate) => candidate.id === productId) ?? null);
      const projects = entry.projects
        .filter((project) => place.projectIds === null || place.projectIds.includes(project.id))
        .map(({ id, name }) => ({ id, name }));
      return { product: { id: entry.id, name: entry.name }, projects };
    },
  ),
  read(
    'site_areas',
    'The product’s areas as a tree: id, name, parent, order and whether each is archived.',
    productInput,
    async (reader, { productId }) => {
      const { place } = await reader.seen(productId);
      return { areas: await getProductReadService().siteAreas(place) };
    },
  ),
  read(
    'site_requests',
    'The product’s requests, bugs and ideas the person can see: open work and work done in the last 90 days, each with its status.',
    productInput,
    async (reader, { productId }) => {
      const { place, personId } = await reader.seen(productId);
      return getSiteRequests().list(place, personId);
    },
  ),
  read(
    'site_request',
    'One request with its text, areas, notes, files and status.',
    requestInput,
    async (reader, { productId, requestId }) => {
      const { place, personId } = await reader.seen(productId);
      return found(await getSiteRequests().one(place, personId, requestId));
    },
  ),
  read(
    'site_request_progress',
    'Where one request is in delivery, in product language: its stations and what happened at each.',
    requestInput,
    async (reader, { productId, requestId }) => {
      const { place, personId } = await reader.seen(productId);
      const workflow = found(await getSiteRequests().workflow(place, personId, requestId));
      return { stations: getRequestProgress().stations(), ...workflow };
    },
  ),
];

async function startOf(
  place: SiteAskPlace,
  personId: string,
  subject: SiteAskSubject,
): Promise<SiteAskStart | null> {
  if (subject.kind === 'product') return { kind: 'product', subjectId: place.productId };
  if (subject.kind === 'area') {
    const areas = await getProductReadService().siteAreas(place);
    return areas.some((area) => area.id === subject.id)
      ? { kind: 'area', subjectId: subject.id }
      : null;
  }
  const kind = await getSiteRequests().kindOf(place, personId, subject.id);
  return kind === null ? null : { kind, subjectId: subject.id };
}

async function labelOf(
  place: SiteAskPlace,
  personId: string,
  subject: SiteAskSubject,
): Promise<string | null> {
  if (subject.kind === 'product') return null;
  if (subject.kind === 'area') {
    const areas = await getProductReadService().siteAreas(place);
    const byId = new Map(areas.map((area) => [area.id, area]));
    const path: string[] = [];
    const seen = new Set<string>();
    for (let at = byId.get(subject.id); at !== undefined && !seen.has(at.id); ) {
      seen.add(at.id);
      path.unshift(at.name);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
    return path.length === 0 ? null : `Area ${path.join(' › ')}`;
  }
  const found = await getSiteRequests().one(place, personId, subject.id);
  if (found === null) return null;
  return found.number === null
    ? `Request ${found.title}`
    : `Request ${found.number} ${found.title}`;
}

export const siteAskReads: SiteAskReads = { tools: () => READS, startOf, labelOf };
