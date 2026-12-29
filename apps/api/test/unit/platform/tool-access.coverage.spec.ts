// `TOOL_ACCESS` covers every tool a person could be offered (_plans/mvp-rework/
// 12-authorize-by-permissions.md, B1, "How to test it works"): every tool of the four registered
// toolsets has an entry and no entry names a tool that is gone; every `PolicyToolName` has one;
// the catalog's `callers: 'systems'` rows are exactly the ones never offered; each scope kind
// agrees with the tool's own arguments; every argument naming an id is a subject resolved to its
// customer, the customer argument itself, or listed here with the reason it needs no resolver.

import * as schemas from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  NOT_PEOPLE_KEYS,
  PERSON_BY_PARENTS,
  PERSON_KEYS,
} from '../../../src/agent-execution/core/domain/model-redaction.js';
import { registerCrToolset } from '../../../src/change-requests/features/agent-interface/mcp.routes.js';
import {
  ACT_ALONE_TOOL_NAMES,
  GATED_TOOL_NAMES,
} from '../../../src/change-requests/features/agent-interface/policy.js';
import { EDITOR_TOOLS } from '../../../src/infrastructure/editor-tools.js';
import { repositoryQuestionTools } from '../../../src/models/features/repository-questions/tools.js';
import { registerEditorTools } from '../../../src/platform/core/agent-toolsets/EditorTools.port.js';
import {
  type CatalogTool,
  getToolset,
  resetToolsets,
  TOOLSET_IDS,
  type ToolsetId,
} from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import {
  accessOf,
  accessOfExecutor,
  offerable,
  offeredPermission,
  SCOPE_KINDS,
  subjectArgument,
  TOOL_ACCESS,
  type ToolAccess,
} from '../../../src/platform/core/agent-toolsets/tool-access.js';
import { SUBJECT_ARG_NAMES } from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import { registerProductToolset } from '../../../src/product/features/agent-interface/tools.js';
import { registerBotToolsets } from '../../../src/run-insights/features/bot-tools/mcp.routes.js';
import { WORK_ACT_TOOL_NAMES } from '../../../src/work-tracking/core/agent-interface/facts.js';
import { registerWorkToolset } from '../../../src/work-tracking/features/agent-interface/mcp.routes.js';

// The argument names a subject is resolved by (`SubjectCustomers`, B2).
const RESOLVED_BY: ReadonlySet<string> = new Set(SUBJECT_ARG_NAMES);

// Ids no resolver reads, each with why: the service checks it against the tool's primary subject
// (the CR, the work item, the intake), or it names no customer's data.
const ROGO_ADMIN_IDS = [
  'agent_delete.agentId',
  'capability_add.members[].repositoryId',
  'capability_change.capabilityId',
  'capability_change.members[].repositoryId',
  'capability_remove.capabilityId',
  'hook_change.hookId',
  'hook_change.systemId',
  'hook_redeliver.changeRequestId',
  'hook_redeliver.hookId',
  'hook_redeliver.systemId',
  'hook_remove.hookId',
  'hook_remove.systemId',
  'hook_test.hookId',
  'hook_test.systemId',
  'hooks_list.systemId',
  'model_entry_change.modelEntryId',
  'model_use_set.entryId',
  'model_use_set.fallbackEntryIds',
  'model_use_set.fallbackEntryIds[]',
  'model_use_set.useId',
  'notifications_mark_read.notificationId',
  'org_delete.id',
  'org_delete_preview.id',
  'org_edit.id',
  'person_grant.personId',
  'person_grant.place.id',
  'person_grant_remove.grantId',
  'repositories_list.projectId',
  'repositories_list.repositoryId',
  'repository_area_map.repositoryId',
  'repository_delete.repositoryId',
  'repository_edit.repositoryId',
  'repository_register.projectId',
  'setting_clear.scope.id',
  'setting_set.scope.id',
  'system_add.auth0ClientId',
  'system_add.proposesForCustomerId',
  'system_change.auth0ClientId',
  'system_change.proposesForCustomerId',
  'system_change.systemId',
];
const NOT_SUBJECTS: Record<string, string> = {
  ...Object.fromEntries(
    ROGO_ADMIN_IDS.map((id) => [
      id,
      'rogo.admin holds this tool across Rogo: no customer narrows it',
    ]),
  ),
  functionalAreaId:
    'a key of a repository’s code map: read inside the repository the call names, which is a subject',
  'forwarded_question_send.choices[].id': 'the caller’s own name for a choice of the question',
  'known_facts_list.changeRequestId': 'rogo.admin reads known facts of any customer',
  'known_fact_decide.knownFactId': 'rogo.admin decides known facts of any customer',
  'known_fact_retire.knownFactId': 'rogo.admin decides known facts of any customer',
  'in_flight_areas.capabilityId':
    'read among the named customer’s capabilities, which the caller must hold whole',
  'customer_create.clientId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'site_remove.siteId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'site_people.siteId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'site_person_invite.place.id':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'site_person_invite.siteId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'site_person_remove.siteId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'site_person_remove.personId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'site_person_email.siteId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'agent_settings.agentId': 'rogo.admin reads the global agent catalog',
  'agent_update.agentId': 'rogo.admin edits global agents',
  'agent_update.patch.configuration.modelEntryId':
    'the agent editor validates the global model entry',
  'agent_update.patch.configuration.fallbackEntryIds':
    'ordered global model entries for rogo.admin',
  'agent_update.patch.configuration.fallbackEntryIds[]':
    'each fallback is checked by the agent editor',
  'assignments_list.scopeId': 'rogo.admin reads assignments at any scope',
  'assignment_set.scopeId': 'rogo.admin selects a scope verified by the assignment resolver',
  'assignment_set.agentId': 'rogo.admin selects an existing global agent or an explicit skip',
  'assignment_set.panelMemberIds': 'rogo.admin supplies the full ordered panel',
  'assignment_set.panelMemberIds[]': 'the assignment editor checks each agent and the panel rules',
  'assignment_remove.assignmentId': 'rogo.admin removes a single assignment across scopes',
  'site_person_email.personId':
    'an operator tool held by rogo.admin across Rogo: no customer scope narrows it',
  'ticket_board_connect.newWorkGroupId':
    'connect checks the group on the connected Development board',
  'ticket_board_map.modules[].productItemId': 'map checks the item on the shared Product board',
  'ticket_board_connect.ticketsBoardId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_connect.developmentBoardId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_connect.systemId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_preview.connectionId':
    'rogo.admin is required and preview checks the connection scope',
  'ticket_board_preview.ticketId':
    'preview checks membership in the scoped Tickets board before gathering evidence',
  'ticket_board_run.connectionId': 'rogo.admin is required and run checks the connection scope',
  'ticket_board_run.previewId': 'run verifies the stored preview belongs to the named connection',
  'ticket_board_run.workItemId': 'the mirror reads work in the customer of the scoped connection',
  'ticket_board_map.modules[].projectId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_map.modules[].repositoryId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_map.modules[].ownerId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_map.connectionId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_map.modules[].itemId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_map.modules[].parentItemId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_map.catchAllItemId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_map.catchAllOwnerId': 'map checks the person among the Development board’s users',
  'ticket_board_discover.connectionId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_discover.ticketsBoardId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'ticket_board_discover.developmentBoardId':
    'an operator tool held by rogo.admin across Rogo: the connection’s own scope check holds every id to the customer it names',
  'skip_step.planPhaseId':
    'a plan phase id inside the change request the call names: recordSkip reads it from that change request’s plan alone',
  'skip_step.stepId':
    'a plan step id inside the change request the call names: recordSkip reads it from that change request’s plan alone',
  'plan_amend.planPhaseId':
    'a plan phase id inside the change request the call names: recordAmendment reads it from that change request’s plan alone',
  'plan_amend.stepId':
    'a plan step id inside the change request the call names: recordAmendment reads it from that change request’s plan alone',
  'cr_wait.cursor.seenIds':
    'signal ids the last wait already told: only filter the change request’s own signals out',
  'cr_wait.cursor.seenIds[]':
    'signal ids the last wait already told: only filter the change request’s own signals out',
  'cr_record.id':
    'an item inside the change request the call names: readCrPart reads it from that change request alone (model-step-tools 5.1)',
  opId: 'a customer-scoped operation receipt key, not a customer entity',
  conversationFileId:
    'a file of the calling conversation: the site act checks its customer and that it is linked to this conversation before linking it anywhere',
  requestNoteId:
    'a note on the named request: SiteWrites reads it under the site place and the request, and removes only a note its person wrote',
  proposalId:
    'a work proposal of the named product: SiteWorkProposals finds it under the site place’s customer and refuses one whose project is not the product’s',
  checkId:
    'a plan check of the pinned customer: plan_file reads it under that customer, and another’s is not found',
  areaId:
    'FeatureStore checks the Area against the feature customer and project in the write transaction',
  toAreaId:
    'FeatureStore checks the destination Area against the feature customer and destination project in the write transaction',
  noteId:
    'NoteService reads the note under the named customer and verifies its subject before changing it',
  fileId:
    'SubjectAttachmentService verifies the file customer and named subject before changing its links',
  fileIds:
    'capture links each uploaded file through SubjectAttachmentService with the pinned customer',
  sourceNoteIds:
    'description revision provenance only; these identifiers grant no access to note content',
  keepAttachmentIds:
    'ProductWorkService accepts only confirmed files from the product/selected areas or pending source ideas; legacy delegates retain their validated feature sources',
  attachmentIds:
    'WorkItemCreator links these files in its store transaction, which verifies their customer',

  ...Object.fromEntries(
    ['idea_convert', 'area_create', 'area_align'].flatMap((tool) => [
      [
        `${tool}.mapping.repositoryId`,
        'AreaSynchronizationService verifies selected repository membership in the pinned customer/product before reading or publishing its map',
      ],
      [
        `${tool}.newFunctionalArea.repositoryId`,
        'AreaSynchronizationService verifies selected repository membership in the pinned customer/product before publishing',
      ],
      [
        `${tool}.mapping.functionalAreaId`,
        'a key of the selected published repository map, validated by AreaSynchronizationService',
      ],
      [
        `${tool}.newFunctionalArea.functionalAreaId`,
        'a proposed repository-local key validated by the canonical governance writer; it grants no access to existing data',
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['idea_convert', 'area_create', 'area_reparent'].map((tool) => [
      `${tool}.parentId`,
      'AreaSynchronizationService and AreaStore require a parent in the pinned customer/product and validate ancestry under the owning write lock',
    ]),
  ),
  repositoryIds:
    'AreaSynchronizationService checks each repository belongs to the pinned product/customer before selecting participating scope',
  'repositoryIds[]':
    'AreaSynchronizationService checks each repository belongs to the pinned product/customer before selecting participating scope',
  areaIds:
    'ProductWorkService and the association store check every area against the pinned product/customer before replacing the set',
  'areaIds[]':
    'ProductWorkService and the association store check every area against the pinned product/customer before replacing the set',
  'product_work_create.parts[].functionalAreas[].functionalAreaId':
    'WorkItemCreator checks the local key against the selected repository code map',
  'product_work_create.draft.customerId':
    'ProductWorkService requires the draft customer to equal its pinned customer',
  'product_work_create.draft.clientId':
    'WorkItemCreator verifies the draft customer belongs to this client',
  'product_work_create.draft.initiativeId':
    'WorkItemCreator resolves the Initiative under the draft customer; product creation refuses initiatives',
  'product_work_create.draft.duplicateOfId':
    'WorkItemCreator resolves the duplicate survivor under the draft customer',
  'product_work_create.draft.functionalAreas[].repositoryId':
    'WorkItemCreator validates repository areas against the repositories of the validated execution project',
  'product_work_create.draft.functionalAreas[].functionalAreaId':
    'a repository-local area key checked by WorkItemCreator against the published code map',

  phaseId: 'a phase of the named change request; its service reads it under that CR',
  activityRecordId: 'a record of the named change request, read under it',
  failedRecordId: 'the failed attempt of the named change request (retry_step binds to it)',
  baseConflictId: 'the named change request’s open conflict (resolve_conflict checks it)',
  itemId: 'an item of the named conflict',
  revisionId: 'a revision of the named ticket’s design (design_review_verdict)',
  permissionId: 'a permission of the pinned customer (revoke_permission reads it there)',
  questionId: 'a question of the named intake',
  askId: 'an ask of the named change request (answer_ask finds it among that CR’s asks)',
  attachmentId: 'an attachment of the named work item (draft_from_attachment)',
  typeId: 'a retrospective type: Rogo-wide configuration, not a customer’s data',
  providerId: 'a model provider: Rogo-wide (rogo scope), names no customer',
  runId: 'a bench run of this stack: Rogo-wide (rogo scope), names no customer',
  buildId: 'a build rogo-admin made: Rogo-wide (rogo scope), names no customer',
  requestId:
    'an owned approval request; the runner resolves its stored subject and rechecks cr.view',
  'next_actions.subject.id':
    'a next-actions subject, resolved whole as `subject` (`<type>:<id>`) by its owning change request',
  'act.subject.id':
    'a next-actions subject, resolved whole as `subject` (`<type>:<id>`) by its owning change request',
  'pending_approvals.subject.id':
    'an optional owned-request filter; each returned row’s subject is checked before its view',
  obligationId: 'an obligation of the named ticket’s documents (design_review_verdict)',
  conditionId: 'a condition of the named verdict',
  threadId: 'a review thread of the named ticket',
  sectionId: 'a section of a document of the named ticket',
  documentId: 'a governance document of the repository of the named CR',
  decisionId: 'a design decision of the repository of the named CR',
  obligationIds: 'obligations of the named ticket (the verdict’s questions)',
  addProjectIds: 'projects of the pinned customer; convert_to_epic checks them there',
  projectIds: 'projects of the pinned or CR subject’s customer; work_item_create checks them there',
  'cr_logs.after':
    'a log cursor (`<timestamp ns>:<skip>`), not a record: it reads on within the named change request (cr-assist-tool-limits 2.3)',
  'intake_logs.after':
    'a log cursor (`<timestamp ns>:<skip>`), not a record: it reads on within the named intake',
  'cr_events.eventId':
    'an event of the named change request; read through the CR-scoped lookup (findOneForCr)',
  'finding_decide.workItemId':
    'only a System may supply it; a person’s call is refused before deciding',
  optionId: 'an option of the named intake’s question',
  // The verdict's own items' ids, not records of any customer.
  'design_review_verdict.verdict.conditions[].id': 'the verdict’s own condition id',
  'design_review_verdict.verdict.comments[].id': 'the verdict’s own comment id',
  'design_review_verdict.verdict.questions[].id': 'the verdict’s own question id',
  'design_review_verdict.verdict.closedRows[].id':
    'a concern key (`<producer>:<obligationId>@<target>`, review-protocol/concern-key.ts) of a finding the reviewer’s last verdict sent back, not an entity id',
  // Cursors, not subjects: a time or the walk's own position.
  'runs_recent.after': 'a cursor (opaque, or a time) over the caller’s customer’s records',
  'retro_feed.after': 'a cursor over the caller’s customer’s retrospective changes',
  'retro_findings.after':
    'a cursor (`<microseconds>.<finding id>`) over the window’s findings, not a record: it reads on after the previous page',
  // top-improvements-tool 7.2 — a suggestion run's own id and its history's cursor.
  'improvements_read.id':
    'a suggestion run’s own id, not a customer’s record: the service holds a pinned caller to its customer’s runs (OUTSIDE_CUSTOMER)',
  'improvements_history.after':
    'a cursor (`<ISO time>.<run id>`) over the scope’s suggestion runs: it reads on after the previous page',
};

// `cust` tools that name no `customerId`, each with why: the guard pins nothing for them, and the
// tool itself drops what lies outside the caller's customers (14, `find_cr`; 12's table).
const CUST_WITHOUT_ARGUMENT: ReadonlySet<string> = new Set([
  // A number names change requests across customers; matches outside the caller's are dropped.
  'find_cr',
  // The answer blocks (model-step-tools 10.1) find their change request by number through
  // `find_cr` itself, read again for the caller (`catalog-reads.ts`).
  'answer_cr_now',
  'answer_cr_reviews',
  'answer_cr_timing',
  'answer_cr_changes',
  'answer_cr_errors',
]);

// Every argument path of a tool's input, through optionals, unions, arrays and nested objects:
// `edge.afterId`, `after[]`, `answers[].questionId`.
function argPaths(schema: z.ZodType, prefix = ''): string[] {
  let current = schema as unknown as { _zod?: { def?: Record<string, unknown> } };
  for (;;) {
    const def = current._zod?.def;
    if (def === undefined) return [];
    const type = def['type'] as string;
    if (
      ['optional', 'nullable', 'default', 'readonly', 'prefault', 'nonoptional', 'catch'].includes(
        type,
      )
    ) {
      current = def['innerType'] as typeof current;
      continue;
    }
    if (type === 'pipe') {
      current = def['in'] as typeof current;
      continue;
    }
    if (type === 'object') {
      return Object.entries(def['shape'] as Record<string, z.ZodType>).flatMap(([key, value]) => [
        `${prefix}${key}`,
        ...argPaths(value, `${prefix}${key}.`),
      ]);
    }
    if (type === 'array') {
      const at = `${prefix.replace(/\.$/, '')}[]`;
      return [at, ...argPaths(def['element'] as z.ZodType, `${at}.`)];
    }
    if (type === 'union') {
      return [
        ...new Set((def['options'] as z.ZodType[]).flatMap((option) => argPaths(option, prefix))),
      ];
    }
    return [];
  }
}

const lastName = (path: string): string =>
  path.replace(/\[\]$/, '').split('.').at(-1)?.replace(/\[\]$/, '') ?? path;

const namesAnId = (path: string): boolean => {
  const name = lastName(path);
  return name === 'id' || name === 'after' || /Ids?$/.test(name);
};

const byName = (a: string, b: string): number => a.localeCompare(b);

const toolsOf = (id: ToolsetId): readonly CatalogTool[] => getToolset(id).tools;

const entriesOf = (id: ToolsetId): [string, ToolAccess][] =>
  Object.entries(new Map(Object.entries(TOOL_ACCESS)).get(id) ?? {});

beforeAll(() => {
  registerCrToolset();
  registerWorkToolset();
  registerEditorTools(EDITOR_TOOLS);
  registerBotToolsets();
  registerProductToolset(repositoryQuestionTools());
});

afterAll(() => {
  resetToolsets();
});

describe('TOOL_ACCESS covers the registered toolsets', () => {
  it.each(TOOLSET_IDS)('%s: every registered tool has an entry, and no entry is stale', (id) => {
    const registered = toolsOf(id)
      .map((tool) => tool.name)
      .toSorted(byName);
    expect(
      entriesOf(id)
        .map(([name]) => name)
        .toSorted(byName),
    ).toEqual(registered);
  });

  it('gives every PolicyToolName and every work act tool an entry', () => {
    for (const name of [...ACT_ALONE_TOOL_NAMES, ...GATED_TOOL_NAMES]) {
      expect(accessOf('rogo-cr', name), name).toBeDefined();
    }
    for (const name of WORK_ACT_TOOL_NAMES) {
      expect(accessOf('rogo-work', name), name).toBeDefined();
    }
  });

  it.each(
    TOOLSET_IDS,
  )('%s: never offers what the catalog keeps a System’s, and offers every other row', (id) => {
    for (const tool of toolsOf(id)) {
      const access = accessOf(id, tool.name);
      if (access === undefined) throw new Error(`no entry for ${id}/${tool.name}`);
      expect(offerable(access), `${id}/${tool.name}`).toBe(tool.callers === 'any');
      // `sys` names no permission; every other row names the one its route needs.
      expect(access.scope.includes('sys'), `${id}/${tool.name}`).toBe(access.permission === null);
    }
  });
});

describe('each entry agrees with its tool', () => {
  it.each(
    TOOLSET_IDS,
  )('%s: scope kinds are known, and `subj` is exactly a list of subjects', (id) => {
    for (const [name, access] of entriesOf(id)) {
      for (const kind of access.scope) expect(SCOPE_KINDS, `${id}/${name}`).toContain(kind);
      expect(access.scope.length, `${id}/${name}`).toBeGreaterThan(0);
      if (access.scope.includes('subj')) {
        expect(access.subjects?.length ?? 0, `${id}/${name}`).toBeGreaterThan(0);
      }
      // A rogo or rogo-x tool reaches no customer through a subject or an argument.
      if (access.scope.includes('rogo') || access.scope.includes('rogo-x')) {
        expect(
          access.scope.filter((kind) => kind === 'cust'),
          `${id}/${name}`,
        ).toEqual([]);
      }
    }
  });

  it.each([
    'rogo-cr',
    'rogo-work',
    'product',
  ] as const)('%s: `cust` exactly where the tool names `customerId`', (id) => {
    for (const tool of toolsOf(id)) {
      const access = accessOf(id, tool.name);
      if (access === undefined || !offerable(access)) continue;
      const names = argPaths(z.object(tool.inputShape));
      expect(access.scope.includes('cust'), `${id}/${tool.name}`).toBe(
        names.includes('customerId') || CUST_WITHOUT_ARGUMENT.has(tool.name),
      );
    }
  });

  it('rogo: the bots’ tools name no customer argument — their customer is the caller’s', () => {
    for (const tool of toolsOf('rogo')) {
      expect(argPaths(z.object(tool.inputShape)), tool.name).not.toContain('customerId');
    }
  });

  it.each(
    TOOLSET_IDS,
  )('%s: every declared subject is an argument of the tool, with a resolver', (id) => {
    for (const tool of toolsOf(id)) {
      const access = accessOf(id, tool.name);
      const names = argPaths(z.object(tool.inputShape));
      for (const subject of access?.subjects ?? []) {
        expect(names, `${id}/${tool.name}: ${subject}`).toContain(subject);
        expect(RESOLVED_BY.has(subjectArgument(subject)), `${id}/${tool.name}: ${subject}`).toBe(
          true,
        );
      }
    }
  });

  it.each(
    TOOLSET_IDS,
  )('%s: every argument naming an id is a subject, the customer, or listed with its reason', (id) => {
    const unexplained: string[] = [];
    for (const tool of toolsOf(id)) {
      const access = accessOf(id, tool.name);
      if (access === undefined || !offerable(access)) continue;
      const subjects = new Set((access.subjects ?? []).map((path) => path.replace(/\[\]$/, '')));
      for (const path of argPaths(z.object(tool.inputShape)).filter((path) => namesAnId(path))) {
        if (path === 'customerId' || subjects.has(path.replace(/\[\]$/, ''))) continue;
        const why = NOT_SUBJECTS[`${tool.name}.${path}`] ?? NOT_SUBJECTS[lastName(path)];
        if (why === undefined) unexplained.push(`${tool.name}: ${path}`);
      }
    }
    expect(unexplained).toEqual([]);
  });
});

describe('reading the map', () => {
  it('reads intake_approve’s permission over the intake’s stored kind, and offers it to a Requester', () => {
    const access = accessOf('rogo-cr', 'intake_approve');
    const permission = access?.permission;
    if (permission === null || permission === undefined || typeof permission === 'string') {
      throw new Error('intake_approve reads its permission over the subject');
    }
    expect(permission.of('single')).toBe('cr.process');
    expect(permission.of('epic')).toBe('work.edit');
    // An intake the fact cannot read is held to the stricter.
    expect(permission.of(null)).toBe('cr.process');
    if (access === undefined) throw new Error('intake_approve has an entry');
    expect(offeredPermission(access)).toBe('work.edit');
  });

  it('finds an approval request’s entry by its executor name (C2)', () => {
    expect(accessOfExecutor('pause_cr')).toMatchObject({
      toolset: 'rogo-cr',
      access: { permission: 'work.control' },
    });
    expect(accessOfExecutor('start_anyway')).toMatchObject({
      toolset: 'rogo-work',
      access: { permission: 'cr.process' },
    });
    expect(accessOfExecutor('mark_done')?.access.permission).toBe('work.edit');
    expect(accessOfExecutor('approve')?.access.permission).toBe('cr.approve');
    expect(accessOfExecutor('no_such_tool')).toBeUndefined();
  });

  it('holds the decided rows: provider tools rogo.admin, system_status work.view, rogo-x rogo.view', () => {
    for (const tool of ['providers_list', 'provider_models', 'provider_history']) {
      expect(accessOf('rogo-ops', tool)).toMatchObject({
        permission: 'rogo.admin',
        scope: ['rogo'],
      });
    }
    expect(accessOf('rogo-ops', 'system_status')).toMatchObject({ permission: 'work.view' });
    for (const tool of ['subscriptions_list', 'run_costs']) {
      expect(accessOf('rogo-ops', tool)).toMatchObject({
        permission: 'rogo.view',
        scope: ['rogo-x'],
      });
    }
    expect(accessOf('rogo-cr', 'recover_cr')?.permission).toBe('rogo.admin');
    expect(accessOf('rogo-work', 'start_anyway')?.permission).toBe('cr.process');
    expect(accessOf('rogo-cr', 'edit_draft')?.permission).toBe('work.edit');
  });
});

// _plans/retro-findings-tool.md, 4.4 — the cross-run findings read is a Rogo-wide view across
// customers, as run_costs.
describe('retro_findings', () => {
  it('is rogo.view, rogo-x, and a read any person through a model may make', () => {
    expect(accessOf('rogo-ops', 'retro_findings')).toMatchObject({
      permission: 'rogo.view',
      scope: ['rogo-x'],
    });
    expect(toolsOf('rogo-ops').find((t) => t.name === 'retro_findings')).toMatchObject({
      effect: 'read',
      callers: 'any',
    });
  });
});

// _plans/tech-debt-from-retros/top-improvements-tool.md, 7.2 — the improvement suggestions read
// across customers, as retro_findings: the start an act with no card, the reads reads.
describe('improvements_suggest, improvements_read, improvements_history', () => {
  it('are rogo.view, rogo-x; the start a card-less act, the others reads any person may make', () => {
    for (const name of ['improvements_suggest', 'improvements_read', 'improvements_history']) {
      expect(accessOf('rogo-ops', name)).toMatchObject({
        permission: 'rogo.view',
        scope: ['rogo-x'],
      });
    }
    const ops = toolsOf('rogo-ops');
    expect(ops.find((t) => t.name === 'improvements_suggest')).toMatchObject({
      effect: 'act',
      card: false,
      callers: 'any',
    });
    for (const name of ['improvements_read', 'improvements_history']) {
      expect(ops.find((t) => t.name === name)).toMatchObject({ effect: 'read', callers: 'any' });
    }
  });
});

// ── result keys (B3) ─────────────────────────────────────────────────────────

// Keys a result schema holds that look like a person but are not one, with why.
const NOT_A_PERSON: ReadonlyMap<string, string> = new Map(
  Object.entries({
    person: 'run audit: whether a person delivered it (a boolean)',
    byStatus: 'counts of change requests by status',
    caughtByGate: 'a flag: the gate caught it',
    caughtByJudge: 'a flag: the judge caught it',
    caughtByReadyCheck: 'a flag: the ready check caught it',
  }),
);
// Parents under which `by` names no person: readiness `{ kind: 'ended', by }` is how it ended.
const BY_NOT_A_PERSON_UNDER = new Set(['readiness']);

const looksLikeAPerson = (key: string): boolean =>
  /By$|By[A-Z]|^by$|^userId$|^reporter$|^person$|^owner$|^requester$|^author$/.test(key);

// Every `[parent, key]` of a result schema, through optionals, unions, arrays, records and lazies.
function resultKeys(
  schema: unknown,
  parent: string,
  out: Set<string>,
  seen = new Set<unknown>(),
): void {
  if (schema === null || typeof schema !== 'object' || seen.has(schema)) return;
  seen.add(schema);
  const raw = (schema as { _zod?: { def?: Record<string, unknown> } })._zod?.def;
  if (raw === undefined) return;
  const def = new Map(Object.entries(raw));
  const inner = (key: string): void => {
    resultKeys(def.get(key), parent, out, seen);
  };
  const type = def.get('type') as string;
  switch (type) {
    case 'optional':
    case 'nullable':
    case 'default':
    case 'readonly':
    case 'prefault':
    case 'nonoptional':
    case 'catch': {
      inner('innerType');
      break;
    }
    case 'lazy': {
      resultKeys((def.get('getter') as () => unknown)(), parent, out, seen);
      break;
    }
    case 'pipe': {
      inner('in');
      break;
    }
    case 'array': {
      inner('element');
      break;
    }
    case 'record': {
      inner('valueType');
      break;
    }
    case 'intersection': {
      inner('left');
      inner('right');
      break;
    }
    case 'union': {
      for (const option of def.get('options') as unknown[]) resultKeys(option, parent, out, seen);
      break;
    }
    case 'object': {
      for (const [key, value] of Object.entries(def.get('shape') as Record<string, unknown>)) {
        out.add(`${parent}>${key}`);
        resultKeys(value, key, out, seen);
      }
      break;
    }
    default:
  }
}

describe('every result key that names a person is redacted (B3)', () => {
  const maps = Object.entries(schemas).filter(([name]) => name.endsWith('_TOOL_RESULTS'));

  it('reads the change request and work tracking result maps', () => {
    const names = maps.map(([name]) => name);
    expect(names).toEqual(
      expect.arrayContaining(['CR_READ_TOOL_RESULTS', 'WORK_READ_TOOL_RESULTS']),
    );
  });

  it('finds each one a redaction key, a `by` under a person’s parent, or listed as not a person', () => {
    const keys = new Set<string>();
    for (const [, map] of maps) {
      for (const [tool, schema] of Object.entries(map as Record<string, unknown>)) {
        resultKeys(schema, tool, keys);
      }
    }
    const unexplained = [...keys].filter((pair) => {
      const [parent = '', key = ''] = pair.split('>');
      if (!looksLikeAPerson(key)) return false;
      if (PERSON_KEYS.has(key) || NOT_A_PERSON.has(key)) return false;
      if (key === 'by') return !PERSON_BY_PARENTS.has(parent) && !BY_NOT_A_PERSON_UNDER.has(parent);
      return !NOT_PEOPLE_KEYS.has(key);
    });
    expect(unexplained).toEqual([]);
  });

  it('names the opaque fields the key walk covers at run time', () => {
    // An event's `data` (`cr_events`) and an act's `output` (every act tool) hold any shape: the
    // walk renames `by` under them and every person key inside them, proved by
    // `model-redaction.spec.ts`'s planted `cr.gate.overridden` and `resolve_conflict` cases.
    expect(PERSON_BY_PARENTS.has('data')).toBe(true);
    expect(PERSON_BY_PARENTS.has('output')).toBe(true);
  });
});

// The Ask workspace tools are a scoped read and a carded mutation, respectively. Full Ask
// changes the execution path, not this permission/subject table.
describe('Ask workspace tool access', () => {
  it('holds the script and hotfix to their change request and the person’s existing permissions', () => {
    expect(accessOf('rogo-cr', 'cr_run_check')).toMatchObject({
      permission: 'cr.view',
      subjects: ['changeRequestId'],
    });
    expect(accessOf('rogo-cr', 'cr_hotfix')).toMatchObject({
      permission: 'cr.process',
      subjects: ['changeRequestId'],
    });
    expect(GATED_TOOL_NAMES).toContain('cr_hotfix');
  });
});

it('separates answering Delivery, operating it and managing work', () => {
  expect(accessOfExecutor('answer_ask')?.access.permission).toBe('cr.answer');
  expect(accessOfExecutor('answer_ticket')?.access.permission).toBe('cr.process');
  for (const tool of [
    'area_create',
    'area_reparent',
    'area_delete',
    'order_after',
    'remove_order',
    'set_areas',
    'work_item_areas_set',
  ]) {
    expect(accessOfExecutor(tool)?.access.permission, tool).toBe('work.manage');
  }
});
