import { conversationSubjectResolvers } from '../../../src/agent-execution/core/conversations/subject-customers.js';
import {
  type ConversationStore,
  registerConversationStore,
  resetConversationStore,
} from '../../../src/agent-execution/core/ports/ConversationStore.port.js';
import { InMemoryFeatureStore } from '../../../src/product/core/ports/__fakes__/InMemoryFeatureStore.js';
import {
  type IAreaStore,
  registerAreaStore,
  resetAreaStore,
} from '../../../src/product/core/ports/AreaStore.port.js';
import {
  type IDescriptionStore,
  registerDescriptionStore,
  resetDescriptionStore,
} from '../../../src/product/core/ports/DescriptionStore.port.js';
import {
  registerFeatureStore,
  resetFeatureStore,
} from '../../../src/product/core/ports/FeatureStore.port.js';
import {
  type IIdeaStore,
  registerIdeaStore,
  resetIdeaStore,
} from '../../../src/product/core/ports/IdeaStore.port.js';
import {
  type INoteStore,
  registerNoteStore,
  resetNoteStore,
} from '../../../src/product/core/ports/NoteStore.port.js';
import {
  type IPlanCheckStore,
  registerPlanCheckStore,
  resetPlanCheckStore,
} from '../../../src/product/core/ports/PlanCheckStore.port.js';
import { productSubjectResolvers } from '../../../src/product/core/subject-customers.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { attachmentSubjectResolvers } from '../../../src/work-tracking/core/attachments/subject-customers.js';
import {
  type Attachments,
  registerAttachments,
  resetAttachments,
} from '../../../src/work-tracking/core/ports/Attachments.port.js';
// `SubjectCustomers` (_plans/mvp-rework/12-authorize-by-permissions.md, B2): whose a tool call's
// subject is, one resolver per argument name, each filled by its own domain from the composition
// root. A case per resolver over the ports it reads; the domains never answer for one name twice;
// together they answer every name `TOOL_ACCESS` resolves by; and a name nobody registered throws
// instead of answering "inside" or "outside".

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type IInteractiveTicketService,
  registerInteractiveTicketService,
  resetInteractiveTicketService,
} from '../../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  type IIntakeStore,
  registerIntakeStore,
  resetIntakeStore,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import {
  intakeKindOf,
  intakeSubjectResolvers,
} from '../../../src/change-requests/core/cr-intake/subject-customers.js';
import {
  type ChangeRequestGateway,
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  type IStepIns,
  registerStepIns,
  resetStepIns,
} from '../../../src/change-requests/core/ports/StepIns.port.js';
import { changeRequestSubjectResolvers } from '../../../src/change-requests/core/subject-customers.js';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { organizationSubjectResolvers } from '../../../src/organization/core/subject-customers.js';
import {
  getSubjectCustomers,
  registerSubjectFact,
  registerSubjectResolvers,
  resetSubjectCustomers,
  SUBJECT_ARG_NAMES,
  type SubjectArgName,
} from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import {
  type RunAnalysisService,
  registerRunAnalysisService,
  resetRunAnalysisService,
} from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  type FindingDecisions,
  registerFindingDecisions,
  resetFindingDecisions,
} from '../../../src/run-insights/core/run-retrospectives/FindingDecisions.js';
import {
  type RunRetrospectiveService,
  registerRunRetrospectiveService,
  resetRunRetrospectiveService,
} from '../../../src/run-insights/core/run-retrospectives/RunRetrospectiveService.js';
import { runInsightsSubjectResolvers } from '../../../src/run-insights/features/bot-tools/subject-customers.js';
import {
  defineSubject,
  NextActionsRegistry,
  NextActionsService,
  registerNextActions,
  resetNextActions,
} from '../../../src/shared/core/next-actions/index.js';
import {
  registerWorkItemProposals,
  resetWorkItemProposals,
  type WorkItemProposals,
} from '../../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import {
  type IWorkItemStore,
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { workItemSubjectResolvers } from '../../../src/work-tracking/core/work-items/subject-customers.js';
import { jobFixture, silentAudit } from '../../port-contracts/next-actions/fake-subject.js';

const DOMAINS = {
  conversations: conversationSubjectResolvers(),
  attachments: attachmentSubjectResolvers(getSubjectCustomers),
  product: productSubjectResolvers(),
  changeRequests: changeRequestSubjectResolvers(),
  organization: organizationSubjectResolvers(),
  workItems: workItemSubjectResolvers(),
  intakes: intakeSubjectResolvers(getSubjectCustomers),
  runInsights: runInsightsSubjectResolvers(),
};

const byId = <T>(rows: Record<string, T>) => {
  const map = new Map(Object.entries(rows));
  return (id: string): Promise<T | null> => Promise.resolve(map.get(id) ?? null);
};

beforeEach(() => {
  for (const resolvers of Object.values(DOMAINS)) registerSubjectResolvers(resolvers);
  registerSubjectFact('intake.kind', intakeKindOf);

  registerChangeRequestService({
    findById: byId({
      'cr-a': { id: 'cr-a', repositoryId: 'repo-a' },
      'cr-b': { id: 'cr-b', repositoryId: 'repo-b' },
    }),
  } as unknown as IChangeRequestService);
  registerChangeRequestGateway({
    summaries: () =>
      Promise.reject(
        new Error('Invalid projected design authority: accepted revise has no evidence'),
      ),
  } as unknown as ChangeRequestGateway);
  const keys = ['a', 'b'];
  registerOrgDirectory(
    new FakeOrgDirectory({
      clients: [],
      customers: keys.map((key) => ({ id: `cust-${key}`, name: key, clientId: `client-${key}` })),
      products: keys.map((key) => ({
        id: `product-${key}`,
        customerId: `cust-${key}`,
        name: key,
        projects: [{ id: `proj-${key}`, productId: `product-${key}`, name: key }],
      })),
      repositories: keys.map((key) => ({
        id: `repo-${key}`,
        projectId: `proj-${key}`,
        name: key,
        defaultBranch: 'main',
      })),
    }),
  );
  registerConversationStore({
    get: byId({ chat: { customerId: 'cust-a' } }),
  } as unknown as ConversationStore);
  registerAttachments({
    get: byId({ file: { customerId: 'cust-a' }, foreign: { customerId: 'cust-b' } }),
    ownersOf: () => Promise.resolve([{ kind: 'work_item', id: 'wi-a' }]),
  } as unknown as Attachments);
  registerInteractiveTicketService({
    findById: byId({ 'ticket-a': { id: 'ticket-a', changeRequestId: 'cr-a' } }),
  } as unknown as IInteractiveTicketService);
  registerWorkItemStore({
    ownerOf: byId({
      'wi-a': { customerId: 'cust-a', projectIds: ['proj-a'] },
      'wi-many': { customerId: 'cust-a', projectIds: ['proj-a', 'other'] },
      'wi-none': { customerId: 'cust-a', projectIds: [] },
      'wi-orphan': { customerId: 'cust-a', projectIds: ['missing'] },
      'wi-moved': { customerId: 'cust-a', projectIds: ['proj-b'] },
    }),
  } as unknown as IWorkItemStore);
  registerIntakeStore({
    get: byId({
      'intake-a': { id: 'intake-a', customerId: 'cust-a', kind: 'epic' },
      'intake-b': { id: 'intake-b', customerId: 'cust-b', kind: 'bug' },
    }),
  } as unknown as IIntakeStore);
  registerFindingDecisions({
    ownerOf: byId({ 'finding-a': { customerId: 'cust-a', changeRequestId: 'cr-a' } }),
  } as unknown as FindingDecisions);
  registerRunRetrospectiveService({
    get: byId({ 'retro-b': { id: 'retro-b', customerId: 'cust-b', changeRequestId: 'cr-b' } }),
  } as unknown as RunRetrospectiveService);
  registerRunAnalysisService({
    answerOf: byId({
      'analysis-a': { customerId: 'cust-a', recordIds: ['record-a'], changeRequestId: 'cr-a' },
      'analysis-many': {
        customerId: 'cust-a',
        recordIds: ['record-a', 'record-b'],
        changeRequestId: 'cr-a',
      },
    }),
  } as unknown as RunAnalysisService);
});

afterEach(() => {
  resetFeatureStore();
  resetConversationStore();
  resetAttachments();
  resetSubjectCustomers();
  resetChangeRequestGateway();
  resetChangeRequestService();
  resetStepIns();
  resetWorkItemProposals();
  resetIdeaStore();
  resetAreaStore();
  resetNoteStore();
  resetPlanCheckStore();
  resetDescriptionStore();
  resetNextActions();
  resetOrgDirectory();
  resetInteractiveTicketService();
  resetWorkItemStore();
  resetIntakeStore();
  resetFindingDecisions();
  resetRunRetrospectiveService();
  resetRunAnalysisService();
});

describe('the domains’ resolvers', () => {
  const place = {
    clientId: 'client-a',
    customerId: 'cust-a',
    productId: 'product-a',
    projectId: 'proj-a',
  };
  it.each([
    ['changeRequestId', 'cr-a'],
    ['ticketId', 'ticket-a'],
    ['workItemId', 'wi-a'],
    ['repositoryId', 'repo-a'],
    ['projectId', 'proj-a'],
    ['findingId', 'finding-a'],
    ['analysisId', 'analysis-a'],
    ['fileId', 'file'],
  ])('resolves %s to its project and ancestors', async (name, id) => {
    expect(await getSubjectCustomers().placeOf(name, id)).toEqual(place);
    expect(await getSubjectCustomers().placeOf(name, 'gone')).toBeNull();
  });

  it('resolves a feature from its store and refuses a mismatched owner', async () => {
    const store = new InMemoryFeatureStore();
    registerFeatureStore(store);
    const feature = await store.create({ ...place, title: 'A', opId: 'create', by: 'a' });
    expect(await getSubjectCustomers().placeOf('featureId', feature.id)).toEqual(place);
    const moved = await store.create({
      ...place,
      title: 'B',
      opId: 'moved',
      by: 'a',
      customerId: 'cust-b',
    });
    expect(await getSubjectCustomers().placeOf('toFeatureId', moved.id)).toBeNull();
  });

  it('requires a customer grant when the subject has no single project', async () => {
    for (const id of ['wi-many', 'wi-none']) {
      expect(await getSubjectCustomers().placeOf('workItemId', id)).toEqual({
        customerId: 'cust-a',
      });
    }
    expect(await getSubjectCustomers().placeOf('conversationId', 'chat')).toEqual({
      customerId: 'cust-a',
    });
    expect(await getSubjectCustomers().placeOf('intakeId', 'intake-a')).toEqual({
      customerId: 'cust-a',
    });
    expect(await getSubjectCustomers().placeOf('analysisId', 'analysis-many')).toEqual({
      customerId: 'cust-a',
    });
    expect(await getSubjectCustomers().placeOf('workItemId', 'wi-orphan')).toBeNull();
    expect(await getSubjectCustomers().placeOf('workItemId', 'wi-moved')).toBeNull();
    expect(await getSubjectCustomers().placeOf('attachmentId', 'foreign')).toBeNull();
  });

  it('answer every name TOOL_ACCESS resolves by, and no name twice', () => {
    const names = Object.values(DOMAINS).flatMap((resolvers) => Object.keys(resolvers));
    expect(new Set(names).size).toBe(names.length);
    expect(names.toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...SUBJECT_ARG_NAMES].toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it.each([
    'changeRequestId',
    'earlierChangeRequestId',
    'laterChangeRequestId',
    'afterId',
    'after',
  ])('%s: a change request’s customer is its repository’s', async (name) => {
    const subjects = getSubjectCustomers();
    await expect(subjects.of(name, 'cr-a')).resolves.toBe('cust-a');
    await expect(subjects.of(name, 'cr-b')).resolves.toBe('cust-b');
    await expect(subjects.of(name, 'cr-gone')).resolves.toBeNull();
  });

  it('ticketId: a ticket’s customer is its change request’s', async () => {
    await expect(getSubjectCustomers().of('ticketId', 'ticket-a')).resolves.toBe('cust-a');
    await expect(getSubjectCustomers().of('ticketId', 'ticket-gone')).resolves.toBeNull();
  });

  it('subject: a next-actions subject’s customer is its owning change request’s', async () => {
    const fixture = jobFixture();
    registerNextActions(
      new NextActionsService(
        new NextActionsRegistry([
          defineSubject({
            ...fixture.registration,
            auditSubject: (id) => (id === 'j-owned' ? { changeRequestId: 'cr-a' } : {}),
          }),
        ]),
        silentAudit,
      ),
    );
    const subjects = getSubjectCustomers();
    await expect(subjects.of('subject', 'job:j-owned')).resolves.toBe('cust-a');
    await expect(subjects.of('subject', 'job:j-unowned')).resolves.toBeNull();
    await expect(subjects.of('subject', 'nobody:x')).resolves.toBeNull();
    await expect(subjects.of('subject', 'no-colon')).resolves.toBeNull();
    resetNextActions();
  });

  it('repositoryId: the org directory’s owner', async () => {
    await expect(getSubjectCustomers().of('repositoryId', 'repo-b')).resolves.toBe('cust-b');
    await expect(getSubjectCustomers().of('repositoryId', 'repo-gone')).resolves.toBeNull();
  });

  it.each([
    'workItemId',
    'afterWorkItemId',
    'duplicateOfId',
    'id',
  ])('%s: a work item’s owner, whatever customer is picked', async (name) => {
    await expect(getSubjectCustomers().of(name, 'wi-a')).resolves.toBe('cust-a');
    await expect(getSubjectCustomers().of(name, 'wi-gone')).resolves.toBeNull();
  });

  it('intakeId: the intake’s customer, and its kind as a fact', async () => {
    const subjects = getSubjectCustomers();
    await expect(subjects.of('intakeId', 'intake-b')).resolves.toBe('cust-b');
    await expect(subjects.of('intakeId', 'intake-gone')).resolves.toBeNull();
    await expect(subjects.fact('intake.kind', 'intake-a')).resolves.toBe('epic');
    await expect(subjects.fact('intake.kind', 'intake-b')).resolves.toBe('bug');
    await expect(subjects.fact('intake.kind', 'intake-gone')).resolves.toBeNull();
  });

  it('findingId, retrospectiveId, analysisId: the run services’ own answers', async () => {
    const subjects = getSubjectCustomers();
    await expect(subjects.of('findingId', 'finding-a')).resolves.toBe('cust-a');
    await expect(subjects.of('retrospectiveId', 'retro-b')).resolves.toBe('cust-b');
    await expect(subjects.of('analysisId', 'analysis-a')).resolves.toBe('cust-a');
    await expect(subjects.of('analysisId', 'analysis-gone')).resolves.toBeNull();
  });
});

describe('a subject’s place is the same for every caller', () => {
  const PRODUCT_OWNER = { customerId: 'cust-a', productId: 'product-a', projectId: 'proj-a' };
  const CONTENT_OWNER = { customerId: 'cust-a', subject: { kind: 'project', id: 'proj-a' } };
  const KNOWN = new Map<SubjectArgName, string>(
    Object.entries({
      changeRequestId: 'cr-a',
      earlierChangeRequestId: 'cr-a',
      laterChangeRequestId: 'cr-a',
      afterId: 'cr-a',
      after: 'cr-a',
      workItemId: 'wi-a',
      afterWorkItemId: 'wi-a',
      toWorkItemId: 'wi-a',
      duplicateOfId: 'wi-a',
      id: 'wi-a',
      intakeId: 'intake-a',
      findingId: 'finding-a',
      retrospectiveId: 'retro-b',
      analysisId: 'analysis-a',
      repositoryId: 'repo-a',
      ticketId: 'ticket-a',
      stepInId: 'step-in-a',
      workProposalId: 'proposal-a',
      planCheckId: 'check-a',
      subject: 'job:j-owned',
      conversationId: 'chat',
      attachmentId: 'file',
      fileId: 'file',
      attachmentIds: 'file',
      fileIds: 'file',
      noteId: 'note-a',
      sourceNoteIds: 'note-a',
      descriptionRevisionId: 'revision-a',
      productId: 'product-a',
      projectId: 'proj-a',
      featureId: 'feature-a',
      areaId: 'area-a',
      toAreaId: 'area-a',
      ideaId: 'idea-a',
      toProductId: 'product-a',
      toProjectId: 'proj-a',
      toFeatureId: 'feature-a',
      toIdeaId: 'idea-a',
    } satisfies Record<SubjectArgName, string>) as [SubjectArgName, string][],
  );

  beforeEach(() => {
    registerStepIns({
      get: byId({ 'step-in-a': { id: 'step-in-a', changeRequestId: 'cr-a' } }),
    } as unknown as IStepIns);
    registerWorkItemProposals({
      customerOf: byId({ 'proposal-a': 'cust-a' }),
    } as unknown as WorkItemProposals);
    registerIdeaStore({ ownerOf: byId({ 'idea-a': PRODUCT_OWNER }) } as unknown as IIdeaStore);
    registerAreaStore({ ownerOf: byId({ 'area-a': PRODUCT_OWNER }) } as unknown as IAreaStore);
    registerFeatureStore({
      ownerOf: byId({ 'feature-a': PRODUCT_OWNER }),
    } as unknown as InMemoryFeatureStore);
    registerPlanCheckStore({
      ownerOf: byId({ 'check-a': { customerId: 'cust-a', projectId: 'proj-a' } }),
    } as unknown as IPlanCheckStore);
    registerNoteStore({ ownerOf: byId({ 'note-a': CONTENT_OWNER }) } as unknown as INoteStore);
    registerDescriptionStore({
      revisionOwner: byId({ 'revision-a': CONTENT_OWNER }),
    } as unknown as IDescriptionStore);
    const fixture = jobFixture();
    registerNextActions(
      new NextActionsService(
        new NextActionsRegistry([
          defineSubject({
            ...fixture.registration,
            auditSubject: (id) => (id === 'j-owned' ? { changeRequestId: 'cr-a' } : {}),
          }),
        ]),
        silentAudit,
      ),
    );
  });

  it.each(
    SUBJECT_ARG_NAMES,
  )('%s: placed with no caller, and null when it is gone', async (name) => {
    const subjects = getSubjectCustomers();
    expect(await subjects.placeOf(name, KNOWN.get(name) ?? '')).toMatchObject({
      customerId: expect.stringMatching(/^cust-[ab]$/),
    });
    expect(await subjects.placeOf(name, name === 'subject' ? 'job:gone' : 'gone')).toBeNull();
  });

  it('a change request is placed by its row: a projection that throws does not break it', async () => {
    await expect(getSubjectCustomers().placeOf('changeRequestId', 'cr-b')).resolves.toMatchObject({
      customerId: 'cust-b',
      projectId: 'proj-b',
    });
  });
});

describe('the port', () => {
  it('throws for a name nobody registered, never answering in or out', async () => {
    resetSubjectCustomers();
    await expect(getSubjectCustomers().of('changeRequestId', 'cr-a')).rejects.toThrow(
      /No subject resolver for changeRequestId/,
    );
    await expect(getSubjectCustomers().fact('intake.kind', 'intake-a')).rejects.toThrow(
      /No subject fact intake.kind/,
    );
    expect(getSubjectCustomers().resolves('changeRequestId')).toBe(false);
  });

  it('ignores a name it does not know', () => {
    registerSubjectResolvers({ notAName: () => Promise.resolve('x') } as never);
    expect(getSubjectCustomers().resolves('notAName')).toBe(false);
  });
});
