import { askAttachmentCustomer } from '../../src/agent-execution/core/assist/purpose.js';
import { getBaseMoves } from '../../src/change-requests/core/ports/BaseMoves.port.js';
import { getChangeRequestGateway } from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { getDispatchStore } from '../../src/dispatch/core/ports/DispatchStore.port.js';
import { getInFlightItems } from '../../src/dispatch/core/ports/InFlightItems.port.js';
import {
  registerOwnerHolds,
  resetOwnerHolds,
} from '../../src/dispatch/core/ports/OwnerHolds.port.js';
import { getRequestProgress } from '../../src/dispatch/core/ports/RequestProgress.port.js';
import { PublishedCodeMapRefreshEvents } from '../../src/governance/core/code-map-driven-governance/PublishedCodeMapRefreshEvents.js';
import { FakeFunctionalAreaPublication } from '../../src/governance/core/ports/__fakes__/FakeFunctionalAreaPublication.js';
import { ComposedRequestWork } from '../../src/infrastructure/request-work.js';
import { getLogger } from '../../src/logger.js';
import type { IOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { getSiteCallers } from '../../src/organization/core/ports/SiteCallers.port.js';
import { PRODUCT_AREA_SYNC_DEPTH } from '../../src/platform/core/domain/settings/product-subjects.js';
import { emitAudit } from '../../src/platform/core/ports/AuditEmitter.port.js';
import { getSettingOverrides } from '../../src/platform/core/ports/SettingOverrides.port.js';
import { getSubjectCustomers } from '../../src/platform/core/ports/SubjectCustomers.port.js';
import type { SettingsService } from '../../src/platform/core/settings/SettingsService.js';
import { resetSiteStreams } from '../../src/platform/features/middleware/site-stream.js';
import {
  registerWorkActivity,
  resetWorkActivity,
  WorkActivity,
} from '../../src/product/core/activity/work-activity.js';
import {
  AreaService,
  getAreaService,
  getAreaService as getAreaServiceForSite,
  registerAreaService,
  resetAreaService,
} from '../../src/product/core/areas/AreaService.js';
import {
  AreaSynchronizationService,
  registerAreaSynchronizationService,
  resetAreaSynchronizationService,
} from '../../src/product/core/areas/AreaSynchronizationService.js';
import {
  captureIdea as captureSiteIdea,
  captureNote as captureSiteNote,
  removeNote as removeSiteNote,
} from '../../src/product/core/capture/capture.js';
import {
  DescriptionService,
  getDescriptionService,
  registerDescriptionService,
  resetDescriptionService,
} from '../../src/product/core/descriptions/DescriptionService.js';
import {
  IdeaService,
  registerIdeaService,
  resetIdeaService,
} from '../../src/product/core/ideas/IdeaService.js';
import {
  NoteService,
  registerNoteService,
  resetNoteService,
} from '../../src/product/core/notes/NoteService.js';
import { SetterAccess } from '../../src/product/core/policy/setter-access.js';
import {
  registerWorkByPolicy,
  resetWorkByPolicy,
  WorkByPolicy,
} from '../../src/product/core/policy/work-by-policy.js';
import { FakeAttachmentOps } from '../../src/product/core/ports/__fakes__/FakeAttachmentOps.js';
import { FakePlanFitJudge } from '../../src/product/core/ports/__fakes__/FakePlanFitJudge.js';
import { FakeProductReceipts } from '../../src/product/core/ports/__fakes__/FakeProductReceipts.js';
import { FakeProductWorkPolicy } from '../../src/product/core/ports/__fakes__/FakeProductWorkPolicy.js';
import { FakeRequestHolds } from '../../src/product/core/ports/__fakes__/FakeRequestHolds.js';
import { InMemoryAreaMappings } from '../../src/product/core/ports/__fakes__/InMemoryAreaMappings.js';
import { InMemoryAreaStore } from '../../src/product/core/ports/__fakes__/InMemoryAreaStore.js';
import { InMemoryAreaSynchronizationStore } from '../../src/product/core/ports/__fakes__/InMemoryAreaSynchronizationStore.js';
import { InMemoryDescriptionStore } from '../../src/product/core/ports/__fakes__/InMemoryDescriptionStore.js';
import { InMemoryFeatureLinkStore } from '../../src/product/core/ports/__fakes__/InMemoryFeatureLinkStore.js';
import { InMemoryFeatureStore } from '../../src/product/core/ports/__fakes__/InMemoryFeatureStore.js';
import { InMemoryIdeaStore } from '../../src/product/core/ports/__fakes__/InMemoryIdeaStore.js';
import { InMemoryNoteStore } from '../../src/product/core/ports/__fakes__/InMemoryNoteStore.js';
import { InMemoryPlanCheckStore } from '../../src/product/core/ports/__fakes__/InMemoryPlanCheckStore.js';
import { InMemoryPlanFilingStore } from '../../src/product/core/ports/__fakes__/InMemoryPlanFilingStore.js';
import { ProductMemory } from '../../src/product/core/ports/__fakes__/ProductMemory.js';
import { registerAreaStore, resetAreaStore } from '../../src/product/core/ports/AreaStore.port.js';
import {
  registerAttachmentOps,
  resetAttachmentOps,
} from '../../src/product/core/ports/AttachmentOps.port.js';
import {
  registerDescriptionStore,
  resetDescriptionStore,
} from '../../src/product/core/ports/DescriptionStore.port.js';
import {
  registerFeatureLinkStore,
  resetFeatureLinkStore,
} from '../../src/product/core/ports/FeatureLinkStore.port.js';
import {
  registerFeatureStore,
  resetFeatureStore,
} from '../../src/product/core/ports/FeatureStore.port.js';
import { registerIdeaStore, resetIdeaStore } from '../../src/product/core/ports/IdeaStore.port.js';
import { registerNoteStore, resetNoteStore } from '../../src/product/core/ports/NoteStore.port.js';
import {
  getPlanCheckStore,
  registerPlanCheckStore,
  resetPlanCheckStore,
} from '../../src/product/core/ports/PlanCheckStore.port.js';
import {
  registerPlanFilingStore,
  resetPlanFilingStore,
} from '../../src/product/core/ports/PlanFilingStore.port.js';
import {
  getPlanFitJudge,
  registerPlanFitJudge,
  resetPlanFitJudge,
} from '../../src/product/core/ports/PlanFitJudge.port.js';
import {
  registerProductReceipts,
  resetProductReceipts,
} from '../../src/product/core/ports/ProductReceipts.port.js';
import {
  getSimilarRequestJudge,
  registerSimilarRequestJudge,
  resetSimilarRequestJudge,
} from '../../src/product/core/ports/SimilarRequestJudge.port.js';
import { ProductOwnerHolds } from '../../src/product/core/requests/owner-holds.js';
import {
  RequestControls,
  registerRequestControls,
  resetRequestControls,
} from '../../src/product/core/site/request-controls.js';
import {
  registerSiteEvents,
  resetSiteEvents,
  SiteEvents,
} from '../../src/product/core/site/site-events.js';
import {
  getSiteFunctionalAreas,
  registerSiteFunctionalAreas,
  resetSiteFunctionalAreas,
  SiteFunctionalAreas,
} from '../../src/product/core/site/site-functional-areas.js';
import {
  registerSiteIntakeReview,
  resetSiteIntakeReview,
  SiteIntakeReview,
} from '../../src/product/core/site/site-intake-review.js';
import {
  getSiteQuestions,
  registerSiteQuestions,
  resetSiteQuestions,
  SiteQuestions,
} from '../../src/product/core/site/site-questions.js';
import {
  getSiteRequests,
  getSiteRequests as getSiteRequestsForWrites,
  registerSiteRequests,
  resetSiteRequests,
  SiteRequests,
} from '../../src/product/core/site/site-requests.js';
import {
  registerSiteSimilar,
  resetSiteSimilar,
  SiteSimilar,
} from '../../src/product/core/site/site-similar.js';
import {
  registerSiteStatus,
  resetSiteStatus,
  SiteStatus,
} from '../../src/product/core/site/site-status.js';
import {
  registerSiteWorkPolicies,
  resetSiteWorkPolicies,
  SiteWorkPolicies,
} from '../../src/product/core/site/site-work-policy.js';
import {
  getSiteWorkProposals,
  registerSiteWorkProposals,
  resetSiteWorkProposals,
  SiteWorkProposals,
} from '../../src/product/core/site/site-work-proposals.js';
import {
  registerSiteWrites,
  resetSiteWrites,
  SiteWrites,
} from '../../src/product/core/site/site-writes.js';
import {
  getSubjectAttachmentService as getSubjectFilesForSite,
  registerSubjectAttachmentService,
  resetSubjectAttachmentService,
  SubjectAttachmentService,
} from '../../src/product/core/subject-files/SubjectAttachmentService.js';
import {
  getProductReadService,
  getProductReadService as getProductReadsForSite,
  ProductReadService,
  registerProductReadService,
  resetProductReadService,
} from '../../src/product/core/subjects/ProductReadService.js';
import { subjectKinds } from '../../src/product/core/subjects/SubjectKinds.js';
import {
  registerSubjectService,
  resetSubjectService,
  SubjectService,
} from '../../src/product/core/subjects/SubjectService.js';
import { getTicketProposalFacts } from '../../src/product/core/tickets/ticket-proposal-facts.js';
import {
  PlanFilingService,
  registerPlanFilingService,
  resetPlanFilingService,
} from '../../src/product/core/work/PlanFilingService.js';
import {
  getProductWorkService as getProductWorkForSite,
  ProductWorkService,
  registerProductWorkService,
  resetProductWorkService,
} from '../../src/product/core/work/ProductWorkService.js';
import { PlanContextReader } from '../../src/product/core/work/plan-context.js';
import { PlanFiler } from '../../src/product/core/work/plan-file.js';
import { PlanFiles } from '../../src/product/core/work/plan-files.js';
import { AskSimilarRequestJudge } from '../../src/product/infrastructure/models/AskSimilarRequestJudge.js';
import { getPlaceEventFeed, getPlaceEvents } from '../../src/shared/core/ports/PlaceEvents.port.js';
import { getAttachmentAccess } from '../../src/work-tracking/core/ports/AttachmentAccess.port.js';
import {
  AttachmentOwnerRegistry,
  registerAttachmentOwners,
  resetAttachmentOwners,
} from '../../src/work-tracking/core/ports/AttachmentOwners.port.js';
import type { Attachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { getAttachments as getAttachmentsForSite } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { getForwardedQuestions as getForwardedQuestionsForSite } from '../../src/work-tracking/core/ports/ForwardedQuestions.port.js';
import {
  getRecordedAuthors,
  getRecordedAuthors as getRecordedAuthorsForSite,
} from '../../src/work-tracking/core/ports/RecordedAuthors.port.js';
import {
  getRepositoryFunctionalAreas,
  type RepositoryAreasRead,
  registerRepositoryFunctionalAreas,
} from '../../src/work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import { getRequestReads } from '../../src/work-tracking/core/ports/RequestReads.port.js';
import { getRequestWrites as getRequestWritesForSite } from '../../src/work-tracking/core/ports/RequestWrites.port.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemCreator } from '../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemEdits } from '../../src/work-tracking/core/ports/WorkItemEdits.port.js';
import { getWorkItemFiles } from '../../src/work-tracking/core/ports/WorkItemFiles.port.js';
import { getWorkItemOrders } from '../../src/work-tracking/core/ports/WorkItemOrders.port.js';
import { getWorkItemProposals } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { getWorkStatus } from '../../src/work-tracking/core/ports/WorkStatus.port.js';
import { suggestFunctionalAreas } from '../../src/work-tracking/core/work-items/aids/suggest-functional-areas.js';
import { RequestCancellationService } from '../../src/work-tracking/core/work-items/request-cancellation.js';
import { WorkItemWaitsService } from '../../src/work-tracking/core/work-items/work-item-waits.js';
import { EVERYONE } from './tool-call.js';

export function testProduct(
  org: IOrgDirectory,
  attachments: Attachments,
  ownerResolvers: {
    workItem(id: string): Promise<string | null>;
    conversation(id: string): Promise<string | null>;
  },
  settings: SettingsService,
) {
  const memory = new ProductMemory();
  const areas = new InMemoryAreaStore(memory);
  registerAreaStore(areas);
  const features = new InMemoryFeatureStore(memory),
    ideas = new InMemoryIdeaStore(memory),
    links = new InMemoryFeatureLinkStore(memory),
    descriptions = new InMemoryDescriptionStore(memory),
    notes = new InMemoryNoteStore(memory),
    receipts = new FakeProductReceipts(memory),
    ops = new FakeAttachmentOps(memory);
  registerFeatureStore(features);
  registerIdeaStore(ideas);
  registerFeatureLinkStore(links);
  registerDescriptionStore(descriptions);
  registerNoteStore(notes);
  registerProductReceipts(receipts);
  registerAttachmentOps(ops);
  const subjects = new SubjectService(subjectKinds({ org, ideas, areas }));
  registerSubjectService(subjects);
  const publishedAreaRefresh = new PublishedCodeMapRefreshEvents();
  const publishedReads = getRepositoryFunctionalAreas();
  const mapOverrides = new Map<string, RepositoryAreasRead>();
  const functionalAreas = {
    of: (id: string) =>
      mapOverrides.has(id)
        ? Promise.resolve(structuredClone(mapOverrides.get(id) ?? null))
        : publishedReads.of(id),
  };
  registerRepositoryFunctionalAreas(functionalAreas);
  const publication = new FakeFunctionalAreaPublication(
    {
      ...functionalAreas,
      set: (id, read) => {
        mapOverrides.set(id, structuredClone(read));
      },
    },
    publishedAreaRefresh,
  );
  const mappings = new InMemoryAreaMappings(memory);
  const synchronization = new AreaSynchronizationService({
    areas,
    ideas,
    mappings,
    operations: new InMemoryAreaSynchronizationStore(),
    org,
    functionalAreas,
    publisher: publication,
    // The product specs were written for N=1 (custom areas from level 2); the default is 2. The
    // synchronization alone reads N=1 for each known customer unless one is stored, so the
    // settings specs' own rows and history are untouched and a stored override still wins.
    overrides: {
      list: async (options) => {
        const stored = await getSettingOverrides().list(options);
        const customers = (
          await Promise.all((await org.clients()).map((client) => org.customers(client.id)))
        ).flat();
        const legacy = customers
          .filter(
            (customer) =>
              !stored.some(
                (row) =>
                  row.key === PRODUCT_AREA_SYNC_DEPTH.key &&
                  row.scope.level === 'customer' &&
                  row.scope.id === customer.id,
              ),
          )
          .map((customer) => ({
            key: PRODUCT_AREA_SYNC_DEPTH.key,
            scope: { level: 'customer' as const, id: customer.id },
            value: 1,
            changedBy: 'test:fixture',
            changedAt: new Date(0),
          }));
        return [...stored, ...legacy];
      },
      set: (...args) => getSettingOverrides().set(...args),
      reset: (...args) => getSettingOverrides().reset(...args),
      history: (...args) => getSettingOverrides().history(...args),
    },
    logger: {
      warn: () => {
        /* Expected refusal is asserted by each fake-port spec. */
      },
    },
  });
  publishedAreaRefresh.subscribe((repositoryId) => {
    synchronization.enqueue(repositoryId);
  });
  registerAreaSynchronizationService(synchronization);
  settings.registerWriter(PRODUCT_AREA_SYNC_DEPTH.key, synchronization.settingWriter());
  registerAreaService(
    new AreaService({
      store: areas,
      synchronization,
      receipts,
      subjects,
      links,
      workItems: getWorkItemReader(),
    }),
  );

  registerProductReadService(
    new ProductReadService({
      synchronization,
      areas,
      subjects,
      org: org,
      ideas,
      links,
      descriptions,
      notes,
      attachments: attachments,
      workItems: getWorkItemReader(),
      inFlight: getInFlightItems,
      logger: {
        warn: () => {
          /* Fake-port harness keeps expected failures quiet. */
        },
      },
    }),
  );

  registerSiteFunctionalAreas(
    new SiteFunctionalAreas({ org, areas: getRepositoryFunctionalAreas }),
  );
  const workPolicy = new FakeProductWorkPolicy();
  const requestHolds = new FakeRequestHolds();
  registerSiteRequests(
    new SiteRequests({
      requests: getRequestReads,
      progress: getRequestProgress,
      waits: new WorkItemWaitsService(getDispatchStore),
      authors: getRecordedAuthors,
      org,
      areas,
      synchronization,
      links,
      ideas,
      descriptions,
      notes,
      attachments,
      asking: (customerId, ids) => getSiteQuestions().asking(customerId, ids),
      owner: { holds: requestHolds, policy: workPolicy },
    }),
  );
  registerSiteStatus(new SiteStatus({ requests: getSiteRequests, status: getWorkStatus }));
  registerWorkActivity(
    new WorkActivity({
      org,
      moves: getBaseMoves,
      requests: (place, personId, changeRequestIds, since) =>
        getSiteRequests().landedBy(place, personId, changeRequestIds, since, EVERYONE),
    }),
  );
  registerSiteQuestions(
    new SiteQuestions({
      receipts,
      requests: getSiteRequestsForWrites,
      intake: getIntakeActions,
      forwarded: getForwardedQuestionsForSite,
    }),
  );
  registerSiteIntakeReview(
    new SiteIntakeReview({
      requests: getSiteRequestsForWrites,
      intake: getIntakeActions,
      areas: getSiteFunctionalAreas,
    }),
  );
  registerSimilarRequestJudge(new AskSimilarRequestJudge());
  registerSiteSimilar(
    new SiteSimilar({ requests: getSiteRequests, judge: getSimilarRequestJudge }),
  );
  registerSiteEvents(new SiteEvents({ feed: getPlaceEventFeed, org: () => org }));
  registerSiteWrites(
    new SiteWrites({
      links,
      suggest: suggestFunctionalAreas,
      receipts,
      org: () => org,
      requests: getSiteRequestsForWrites,
      work: getProductWorkForSite,
      captureIdea: captureSiteIdea,
      captureNote: captureSiteNote,
      removeNote: removeSiteNote,
      requestWrites: getRequestWritesForSite,
      areas: getAreaServiceForSite,
      siteAreas: (place) => getProductReadsForSite().siteAreas(place),
      attachments: getAttachmentsForSite,
      subjectFiles: getSubjectFilesForSite,
      authors: getRecordedAuthorsForSite,
    }),
  );

  const requestWork = new ComposedRequestWork();
  const setterAccess = new SetterAccess({ callers: getSiteCallers, org: () => org });
  registerOwnerHolds(new ProductOwnerHolds(links, requestHolds));
  const requestControls = new RequestControls({
    links,
    reader: getWorkItemReader,
    intake: getIntakeActions,
    changes: requestWork,
    holds: requestHolds,
    authors: getRecordedAuthorsForSite,
    receipts,
    withdraw: (input) => getProductWorkForSite().withdraw(input, EVERYONE),
  });
  registerRequestControls(requestControls);
  registerWorkByPolicy(
    new WorkByPolicy({
      policy: workPolicy,
      access: setterAccess,
      requests: requestControls,
      links,
      intake: getIntakeActions,
      changes: requestWork,
      ownerOfChange: async (changeRequestId) => {
        const owners = await getWorkItemChangeRequests().workItemsOf([changeRequestId], EVERYONE);
        const owner = owners.get(changeRequestId);
        return owner === undefined ? null : { customerId: owner.customerId, workItemId: owner.id };
      },
      proposals: getWorkItemProposals,
      acceptProposal: (by, customerId, proposalId, projectIds) =>
        getSiteWorkProposals().acceptAs(by, customerId, proposalId, projectIds, EVERYONE),
      org: () => org,
      receipts,
      log: getLogger(),
    }),
  );
  registerSiteWorkPolicies(
    new SiteWorkPolicies({ policy: workPolicy, access: setterAccess, receipts }),
  );
  registerSiteWorkProposals(
    new SiteWorkProposals({
      proposals: getWorkItemProposals,
      tickets: getTicketProposalFacts,
      org: () => org,
      receipts,
      events: getPlaceEvents,
    }),
  );

  const productWork = new ProductWorkService({
    edits: getWorkItemEdits,
    cancellation: new RequestCancellationService({
      ended: (ids) =>
        getChangeRequestGateway()
          .summaries([...ids], EVERYONE)
          .then(
            (rows) =>
              rows.length === ids.length &&
              rows.every((row) => row.status === 'cancelled' || row.status === 'failed'),
          ),
    }),
    orders: getWorkItemOrders,
    org,
    areas,
    links,
    receipts,
    creator: getWorkItemCreator,
    reader: getWorkItemReader(),
    attachments: attachments,
    access: getAttachmentAccess,
    intake: getIntakeActions,
    logger: {
      warn: () => {
        /* Fake-port harness keeps expected failures quiet. */
      },
    },
  });
  registerProductWorkService(productWork);
  registerIdeaService(new IdeaService({ store: ideas, subjects, receipts, synchronization }));
  registerDescriptionService(
    new DescriptionService({ store: descriptions, subjects, receipts, attachments }),
  );
  registerNoteService(new NoteService({ store: notes, subjects, receipts }));
  registerSubjectAttachmentService(
    new SubjectAttachmentService({
      subjects,
      ops,
      receipts,
      attachments,
      workItems: getWorkItemFiles,
    }),
  );
  const orgOwner = async (kind: 'product' | 'project', id: string) => {
    for (const client of await org.clients())
      for (const customer of await org.customers(client.id))
        for (const product of await org.products(customer.id))
          if (
            kind === 'product'
              ? product.id === id
              : product.projects.some((project) => project.id === id)
          )
            return customer.id;
    return null;
  };
  registerAttachmentOwners(
    new AttachmentOwnerRegistry()
      .register('work_item', (id) => ownerResolvers.workItem(id))
      .register('ask_conversation', askAttachmentCustomer)
      .register('target_chat', (id) => ownerResolvers.conversation(id))
      .register('product', (id) => orgOwner('product', id))
      .register('project', (id) => orgOwner('project', id))
      .register('area', (id) => areas.customerOf(id))
      .register('idea', (id) => ideas.customerOf(id))
      .register('description_revision', (id) =>
        Promise.resolve(
          [...memory.state.revisions.values()].find((revision) => revision.id === id)?.customerId ??
            null,
        ),
      )
      .register('work_item_proposal', (id) => getWorkItemProposals().customerOf(id))
      .register(
        'change_request',
        async (id) =>
          (await getSubjectCustomers().placeOf('changeRequestId', id))?.customerId ?? null,
      )
      .register(
        'plan_check',
        async (id) => (await getPlanCheckStore().ownerOf(id))?.customerId ?? null,
      ),
  );
  // Plans in Rogo's work units (_plans/plans-in-rogo-work-units.md, Phases 4–5): the service over
  // these stores, checks in memory and a scripted fit judge a spec answers through `planJudge`.
  const planChecks = new InMemoryPlanCheckStore();
  registerPlanCheckStore(planChecks);
  const planJudge = new FakePlanFitJudge();
  registerPlanFitJudge(planJudge);
  const planFilings = new InMemoryPlanFilingStore();
  registerPlanFilingStore(planFilings);
  const planContext = new PlanContextReader({
    org,
    areas,
    descriptions,
    functionalAreas: getRepositoryFunctionalAreas,
    synchronization,
    reads: getProductReadService(),
  });
  const planFiles = new PlanFiles({ attachments: () => attachments, access: getAttachmentAccess });
  registerPlanFilingService(
    new PlanFilingService({
      files: planFiles,
      edits: getWorkItemEdits,
      context: planContext,
      checks: planChecks,
      filings: planFilings,
      judge: getPlanFitJudge,
      workItems: getWorkItemReader(),
      filer: new PlanFiler({
        files: planFiles,
        context: planContext,
        checks: planChecks,
        filings: planFilings,
        areas: getAreaService,
        descriptions: getDescriptionService,
        work: () => productWork,
        orders: getWorkItemOrders,
        workItems: getWorkItemReader(),
        audit: (event) => {
          emitAudit(event);
        },
      }),
    }),
  );
  return {
    synchronization,
    mappings,
    publication,
    mapOverrides,
    memory,
    features,
    ideas,
    links,
    descriptions,
    notes,
    receipts,
    ops,
    subjects,
    areas,
    planChecks,
    planJudge,
    planFilings,
    workPolicy,
    requestHolds,
  };
}
export function resetTestProduct() {
  resetOwnerHolds();
  resetRequestControls();
  resetWorkByPolicy();
  resetSiteWorkPolicies();
  resetSiteWorkProposals();
  resetPlanFilingService();
  resetPlanCheckStore();
  resetPlanFilingStore();
  resetPlanFitJudge();
  resetProductWorkService();
  resetProductReadService();
  resetSiteRequests();
  resetWorkActivity();
  resetSiteStatus();
  resetSiteFunctionalAreas();
  resetSiteSimilar();
  resetSiteEvents();
  resetSiteWrites();
  resetSiteQuestions();
  resetSiteIntakeReview();
  resetSiteStreams();
  resetSimilarRequestJudge();
  resetSubjectAttachmentService();
  resetAttachmentOwners();
  resetIdeaService();
  resetSubjectService();
  resetDescriptionService();
  resetNoteService();
  resetAreaStore();
  resetAreaService();
  resetAreaSynchronizationService();
  resetFeatureStore();
  resetIdeaStore();
  resetFeatureLinkStore();
  resetDescriptionStore();
  resetNoteStore();
  resetProductReceipts();
  resetAttachmentOps();
}
