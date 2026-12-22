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
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import {
  getWorkActivity,
  WINDOW_DAYS,
  WorkActivityWindowError,
} from '../../core/activity/work-activity.js';
import { getRequestControls } from '../../core/site/request-controls.js';
import { getSiteRequests } from '../../core/site/site-requests.js';
import { getSiteStatus, STALE_DAYS } from '../../core/site/site-status.js';
import { getSiteWorkProposals } from '../../core/site/site-work-proposals.js';
import { getSiteWrites } from '../../core/site/site-writes.js';
import { getProductReadService } from '../../core/subjects/ProductReadService.js';

const product = { productId: z.uuid().describe('The product, as site_place names it.') };
const request = { ...product, requestId: z.uuid().describe('A request id from site_requests.') };
const productInput = z.object(product);
const requestInput = z.object(request);
const staleInput = z.object({
  ...product,
  days: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe(`Days without movement; ${String(STALE_DAYS)} when left out.`),
});
const time = z.iso.datetime({ offset: true });
const windowInput = z.object({
  ...product,
  since: time.describe('Start of the window, an ISO time with the person’s offset.'),
  until: time.optional().describe('End of the window, an ISO time; now when left out.'),
});

async function controller(reader: SiteAskReader, productId: string) {
  const seen = await reader.seen(productId);
  if (!(await seen.canControl())) throw new SiteAskNotFound();
  return seen;
}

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
      const { place, personId, viewer } = await reader.seen(productId);
      return getSiteRequests().list(place, personId, viewer);
    },
  ),
  read(
    'site_request',
    'One request with its text, areas, notes, files and status.',
    requestInput,
    async (reader, { productId, requestId }) => {
      const { place, personId, viewer } = await reader.seen(productId);
      return found(await getSiteRequests().one(place, personId, requestId, viewer));
    },
  ),
  read(
    'site_work_activity',
    `What changed in the product’s code in a window of at most ${String(WINDOW_DAYS)} days, for “what was done today / this week”: one row per change with who, when, what in one line and its size (S, M or L by changed lines); everything Rogo delivered sits under Rogo with the request and who asked; per-person totals.`,
    windowInput,
    async (reader, { productId, since, until }) => {
      const { place, personId, viewer } = await reader.seen(productId);
      try {
        return await getWorkActivity().of(
          place,
          personId,
          {
            since,
            ...(until !== undefined && { until }),
          },
          viewer,
        );
      } catch (error) {
        if (error instanceof WorkActivityWindowError) throw new SiteAskNotFound();
        throw error;
      }
    },
  ),
  read(
    'site_blocked',
    'Requests the person can see that cannot move until someone decides, each with why in product words: what it waits on that was stopped, canceled or has not started.',
    productInput,
    async (reader, { productId }) => {
      const { place, personId, viewer } = await reader.seen(productId);
      return getSiteStatus().blocked(place, personId, viewer);
    },
  ),
  read(
    'site_stale',
    'Requests under way that have not moved in a number of days, each with when it last moved.',
    staleInput,
    async (reader, { productId, days }) => {
      const { place, personId, viewer } = await reader.seen(productId);
      return getSiteStatus().stale(place, personId, viewer, days);
    },
  ),
  read(
    'site_ready_to_close',
    'Requests whose work is all delivered and could be closed, each with any “Done when” line nothing delivered covers. Reading only: closing is the person’s own act.',
    productInput,
    async (reader, { productId }) => {
      const { place, personId, viewer } = await reader.seen(productId);
      return getSiteStatus().readyToClose(place, personId, viewer);
    },
  ),
  read(
    'site_request_controls',
    'For a person who controls the product’s work: which of start, hold, resume, cancel and release one request offers now, each with why when it is not offered, and whether it is on hold. Propose an offered one with its site_request_<act> tool.',
    requestInput,
    async (reader, { productId, requestId }) => {
      const { place, personId, viewer } = await controller(reader, productId);
      found(await getSiteRequests().one(place, personId, requestId, viewer));
      const controls = found(await getRequestControls().of(place, requestId, viewer));
      return Object.fromEntries(Object.entries(controls).filter(([key]) => key !== 'version'));
    },
  ),
  read(
    'site_work_proposals',
    'For a person who controls the product’s work: the work proposed from the support board, pending first, each with its title, kind, ticket, module, summary, project and, once filed, its request number. Propose site_proposal_accept or site_proposal_decline for a pending one.',
    productInput,
    async (reader, { productId }) => {
      const { place, viewer } = await controller(reader, productId);
      const proposals = await getSiteWorkProposals().list(place, viewer);
      return {
        proposals: proposals.map((proposal) => ({
          id: proposal.id,
          status: proposal.status,
          kind: proposal.kind,
          title: proposal.title,
          summary: proposal.summary,
          ticket: proposal.ticket && { name: proposal.ticket.name, module: proposal.ticket.module },
          projectId: proposal.projectId,
          byPolicy: proposal.byPolicy,
          request: proposal.workItem?.number ?? null,
          filingFailed: proposal.filingFailed,
        })),
      };
    },
  ),
  read(
    'site_request_progress',
    'Where one request is in delivery, in product language: its stations and what happened at each.',
    requestInput,
    async (reader, { productId, requestId }) => {
      const { place, personId, viewer } = await reader.seen(productId);
      const workflow = found(await getSiteRequests().workflow(place, personId, requestId, viewer));
      return { stations: getRequestProgress().stations(), ...workflow };
    },
  ),
];

async function startOf(
  place: SiteAskPlace,
  personId: string,
  subject: SiteAskSubject,
  viewer: Viewer,
): Promise<SiteAskStart | null> {
  if (subject.kind === 'product') return { kind: 'product', subjectId: place.productId };
  if (subject.kind === 'area') {
    const areas = await getProductReadService().siteAreas(place);
    return areas.some((area) => area.id === subject.id)
      ? { kind: 'area', subjectId: subject.id }
      : null;
  }
  const kind = await getSiteRequests().kindOf(place, personId, subject.id, viewer);
  return kind === null ? null : { kind, subjectId: subject.id };
}

async function labelOf(
  place: SiteAskPlace,
  personId: string,
  subject: SiteAskSubject,
  viewer: Viewer,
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
  const found = await getSiteRequests().one(place, personId, subject.id, viewer);
  if (found === null) return null;
  return found.number === null
    ? `Request ${found.title}`
    : `Request ${found.number} ${found.title}`;
}

export const siteAskReads: SiteAskReads = {
  tools: () => READS,
  activity: async (place, personId, window, viewer: Viewer) => {
    try {
      const { rows, totals, cut, since, until } = await getWorkActivity().of(
        place,
        personId,
        window,
        viewer,
      );
      return { rows, totals, cut, since, until };
    } catch (error) {
      if (error instanceof WorkActivityWindowError) throw new SiteAskNotFound();
      throw error;
    }
  },
  startOf,
  labelOf,
  projectsFor: (place, draft, viewer: Viewer) =>
    getSiteWrites().chooseProjects(place, draft, viewer),
  controlsVersion: async (place, requestId, viewer: Viewer) => {
    const controls = await getRequestControls().of(place, requestId, viewer);
    return controls?.version ?? null;
  },
  proposalLabel: (place, proposalId, viewer: Viewer) =>
    getSiteWorkProposals().labelOf(place, proposalId, viewer),
};
