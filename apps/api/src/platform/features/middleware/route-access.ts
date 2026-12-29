import type { Permission } from '../../../shared/core/domain/permission.js';
import type { SubjectArgName } from '../../core/ports/SubjectCustomers.port.js';

export type Locator =
  | SubjectArgName
  | 'everything'
  | 'anywhere'
  | 'conversation'
  | 'named'
  | 'customer'
  | 'create'
  | 'convert'
  | 'manyCrs'
  | 'owner'
  | 'productWork'
  | 'productSubject'
  | 'intakeApproval'
  | 'ticketDecision'
  | 'action'
  | 'approval'
  | 'sitePerson'
  | 'sitePlace';
export interface RouteAccess {
  permission: Permission;
  at: Locator;
}
const declared = new Map<string, RouteAccess>();
function declare(permission: Permission, at: Locator, routes: readonly string[]): void {
  for (const route of routes) {
    if (declared.has(route)) throw new Error(`Duplicate permission for ${route}`);
    declared.set(route, { permission, at });
  }
}
export const SITE_PREFIX = '/site/v1';
function declareSite(
  permission: Permission,
  at: 'sitePerson' | 'sitePlace',
  routes: readonly string[],
) {
  declare(
    permission,
    at,
    routes.map((route) => {
      const cut = route.indexOf(' ');
      return `${route.slice(0, cut)} ${SITE_PREFIX}${route.slice(cut + 1)}`;
    }),
  );
}
export const SITE_PLACE = '/products/:productId';
export function routeAccess(method: string, path: string, frozen = false): RouteAccess | undefined {
  if (frozen) return { permission: 'rogo.admin', at: 'everything' };
  return declared.get((method === 'HEAD' ? 'GET' : method.toUpperCase()) + ' ' + path);
}

declare('rogo.view', 'everything', [
  'GET /dev/bench/runs',
  'GET /dev/bench/runs/:id',
  'GET /dev/bench/runs/:id/report',
]);
declare('rogo.admin', 'everything', [
  'POST /people/',
  'POST /people/:id/grants',
  'DELETE /people/grants/:id',
  'POST /sites/',
  'DELETE /sites/:id',
  'POST /sites/:id/people',
  'DELETE /sites/:id/people/:personId',
  'PUT /sites/:id/people/:personId/email',
  'POST /dev/bench/runs',
  'POST /dev/bench/runs/:id/cancel',
  'GET /agents/execution-profiles',
  'GET /agents/harnesses',
  'GET /agents/',
  'GET /agents/name-preview',
  'POST /agents/',
  'GET /agents/:id',
  'PUT /agents/:id',
  'DELETE /agents/:id',
  'GET /providers/kinds',
  'GET /providers/model-rates',
  'PUT /providers/model-rates',
  'DELETE /providers/model-rates',
  'GET /providers/',
  'POST /providers/',
  'PATCH /providers/:id',
  'GET /providers/:id/models',
  'POST /providers/:id/entries',
  'GET /providers/:id/history',
  'PATCH /model-entries/:id',
  'GET /model-uses/',
  'PUT /model-uses/:useId',
  'GET /settings/',
  'GET /settings/unresolved',
  'PUT /settings/:key',
  'DELETE /settings/:key',
  'GET /settings/:key/history',
  'GET /subscriptions/',
  'GET /subscriptions/figures',
  'GET /subscriptions/:harness',
  'PATCH /subscriptions/:harness',
  'POST /subscriptions/:harness/clear-cooldown',
  'POST /subscriptions/:harness/refresh-usage',
  'DELETE /subscriptions/:harness/leases',
  'DELETE /preview-leases/:changeRequestId',
  'GET /run-baselines/',
  'GET /activities/',
  'GET /activities/:activityType',
  'GET /activity-assignments/by-repository/:repositoryId',
  'GET /activity-assignments/effective',
  'POST /activity-assignments/apply-global-defaults',
  'PUT /activity-assignments/',
  'DELETE /activity-assignments/:id',
  'GET /activity-assignments/resolve/:repositoryId/:activityType',
  'GET /known-facts/',
  'POST /known-facts/:id/decision',
  'POST /known-facts/:id/retirement',
  'POST /work-items/agent-interface/mcp',
  'GET /systems/:id/hooks/',
  'POST /systems/:id/hooks/',
  'PATCH /systems/:id/hooks/:hookId',
  'DELETE /systems/:id/hooks/:hookId',
  'POST /systems/:id/hooks/:hookId/test',
  'POST /systems/:id/hooks/:hookId/redeliver',
  'POST /mcp/',
  'POST /mcp/ops',
  'GET /systems/',
  'POST /systems/',
  'PATCH /systems/:id',
  'GET /capabilities/',
  'POST /capabilities/',
  'PUT /capabilities/:id',
  'DELETE /capabilities/:id',
  'GET /deployment/',
  'GET /runs/conversations/:conversationId',
  'POST /runs/conversations/:conversationId/questions',
  'DELETE /runs/conversations/:conversationId',
  'GET /runs/conversations/:conversationId/session/events',
  'POST /change-requests/agent-interface/mcp',
  'POST /dev/seeds/capture',
  'POST /dev/seeds/instantiate',
  'POST /dev/seeds/:crId/start',
  'GET /dev/seeds/',
  'DELETE /dev/seeds/:repo/:scenario/:step',
  'POST /dev/change-requests/',
  'POST /dev/change-requests/:id/start',
  'POST /dev/cr-intake/intakes',
  'POST /dev/cr-intake/intakes/:id/approve',
  'POST /dev/hosted-sessions/park',
]);
declare('work.view', 'anywhere', [
  'GET /me/preferences/:key',
  'PUT /me/preferences/:key',
  'GET /product/ideas',
  'GET /product/tree',
  'GET /product/destinations',
  'GET /product/work-items',
  'GET /tenants/',
  'GET /work-items/choices/',
  'GET /work-items/',
  'GET /work-items/by-number/:number',
  'GET /in-flight/',
  'GET /in-flight/history',
  'GET /in-flight/count',
  'POST /agent-tools/mcp',
  'GET /system-status/',
  'GET /cr-intake/intakes/open',
  'POST /client-events/',
]);
declare('work.view', 'conversation', [
  'GET /conversations/:id',
  'GET /conversations/:id/access',
  'POST /conversations/:id/messages',
  'POST /conversations/:id/answers',
  'GET /conversations/:id/events',
  'POST /conversations/:id/close',
  'POST /conversations/:id/acts/undo',
  'GET /conversations/:id/capture-destinations',
  'POST /conversations/:id/capture',
]);
declare('work.view', 'productSubject', [
  'GET /product/subjects/:kind/:id/description/revisions',
  'GET /product/subjects/:kind/:id/notes',
  'GET /product/subjects/:kind/:id',
]);
declare('work.edit', 'productSubject', [
  'PUT /product/subjects/:kind/:id/description',
  'POST /product/subjects/:kind/:id/description/restore',
  'POST /product/subjects/:kind/:id/notes',
  'PATCH /product/subjects/:kind/:id/notes/:noteId',
  'DELETE /product/subjects/:kind/:id/notes/:noteId',
  'POST /product/subjects/:kind/:id/notes/:noteId/move',
  'POST /product/subjects/:kind/:id/attachments',
  'DELETE /product/subjects/:kind/:id/attachments/:fileId',
  'POST /product/subjects/:kind/:id/attachments/:fileId/move',
]);
declare('work.view', 'areaId', ['GET /product/areas/:id']);
declare('work.manage', 'areaId', [
  'PATCH /product/areas/:id',
  'DELETE /product/areas/:id',
  'PUT /product/areas/:id/parent',
  'PUT /product/areas/:id/archive',
  'PUT /product/areas/:id/alignment',
]);
declare('work.view', 'productId', [
  'GET /product/products/:id/areas',
  'GET /product/products/:id/area-sync',
  'GET /product/products/:id/area-options',
  'GET /product/products/:id/work-area-options',
]);
declare('work.manage', 'productId', [
  'POST /product/products/:id/areas',
  'PUT /product/products/:id/area-repositories',
  'POST /product/products/:id/area-sync/retry',
]);
declare('work.view', 'ideaId', ['GET /product/ideas/:id']);
declare('work.edit', 'named', [
  'POST /product/ideas',
  'POST /product/capture',
  'POST /run-findings/:findingId/decision',
  'POST /run-findings/:findingId/decisions',
  'POST /run-findings/:findingId/decision/file',
  'POST /run-findings/:findingId/proposals',
  'POST /run-retrospectives/:retroId/follow-ups',
  'POST /runs/:crId/questions',
  'POST /runs/:crId/conversations',
  'POST /cr-intake/intakes',
  'POST /intake/draft-from-attachment',
]);
declare('work.edit', 'ideaId', [
  'PATCH /product/ideas/:id',
  'DELETE /product/ideas/:id',
  'POST /product/ideas/:id/convert',
]);
declare('customer.admin', 'everything', ['POST /product/projects', 'PATCH /product/projects/:id']);
declare('work.edit', 'productWork', ['POST /product/products/:id/work-items']);
declare('work.edit', 'productId', ['POST /product/products/:id/work-item-attachments']);
declare('work.manage', 'named', [
  'PUT /product/work-items/:workItemId/areas',
  'PUT /work-items/change-requests/:crId/after/:afterId',
  'DELETE /work-items/change-requests/:crId/after/:afterId',
]);
declare('cr.view', 'repositoryId', ['GET /repositories/:id/git']);
declare('cr.view', 'repositoryId', ['GET /repositories/:id/customer-releases']);
declare('cr.process', 'repositoryId', ['POST /repositories/:id/customer-releases']);
declare('customer.admin', 'repositoryId', ['PUT /repositories/:id/git']);
declare('work.view', 'named', [
  'GET /functional-areas/',
  'GET /work-items/by-change-request/:crId',
  'GET /in-flight/areas',
  'GET /in-flight/areas/answer',
  'GET /run-retrospectives/:retroId',
  'GET /runs/questions/:analysisId',
  'GET /cr-intake/intakes',
]);
declare('work.edit', 'customer', [
  'POST /work-items/aids/similar-work',
  'POST /work-items/aids/suggest-functional-areas',
  'POST /run-retrospectives/',
  'POST /attachments/',
]);
declare('work.view', 'manyCrs', [
  'GET /work-items/by-change-requests',
  'POST /work-items/by-change-requests',
]);
declare('work.view', 'workItemId', [
  'GET /work-items/:id/change-requests',
  'GET /work-items/:id/change-requests/search',
  'GET /work-items/:id/order',
  'GET /work-items/:id/customer',
  'GET /work-items/:id/forwarded-questions',
  'GET /work-items/:id',
  'GET /in-flight/areas/work-item/:id',
]);
declare('work.edit', 'workItemId', [
  'POST /work-items/:id/change-requests/link',
  'POST /work-items/:id/change-requests/unlink',
  'PATCH /work-items/:id',
  'PATCH /work-items/:id/status',
  'DELETE /work-items/:id',
]);
declare('work.manage', 'workItemId', [
  'PUT /work-items/:id/after/:afterWorkItemId',
  'DELETE /work-items/:id/after/:afterWorkItemId',
]);
declare('cr.process', 'named', ['POST /work-items/change-requests/:crId/start']);
declare('cr.process', 'workItemId', ['POST /work-items/:id/forwarded-questions']);
declare('work.edit', 'convert', ['POST /work-items/:id/convert-to-epic']);
declare('work.edit', 'create', ['POST /work-items/']);
declare('work.view', 'customer', [
  'GET /agent-trace/questions/:customerId',
  'GET /in-flight/areas/capability',
  'GET /run-retrospectives/',
]);
declare('cr.view', 'customer', ['GET /dispatch/', 'GET /dispatch/permissions']);
declare('cr.view', 'changeRequestId', [
  'GET /dispatch/change-requests/:id/check',
  'GET /change-requests/:id/run-audit/',
  'GET /change-requests/:id/run-retrospectives/',
  'GET /change-requests/:id/park-suggestion',
  'GET /change-requests/:id/pause',
  'GET /change-requests/:id',
  'GET /change-requests/:id/snapshot',
  'GET /change-requests/:id/step-files',
  'GET /change-requests/:id/attempts/:recordId/review-evidence',
  'GET /change-requests/:id/changes',
  'GET /change-requests/:id/changes/file',
  'GET /change-requests/:id/file',
  'GET /change-requests/:id/events',
  'GET /change-requests/:id/tickets/open',
  'GET /change-requests/:id/tickets/:ticketId/design-review/state',
  'GET /change-requests/:id/tickets/:ticketId/session/snapshot',
  'GET /change-requests/:id/tickets/:ticketId/session/events',
  'GET /change-requests/:id/redo/preview',
  'GET /change-requests/:id/redo/steps',
  'GET /change-requests/:id/redo/requests',
  'GET /change-requests/:id/base-conflict',
  'GET /change-requests/:id/workflow-status',
  'GET /change-requests/:id/step-ins',
  'GET /change-requests/:id/step-ins/offer/:recordId',
  'GET /change-requests/:id/asks',
  'GET /change-requests/:id/asks/:askId',
  'GET /change-requests/:id/activities/:activityRecordId/tool-calls',
]);
declare('cr.process', 'customer', [
  'POST /dispatch/dismiss',
  'PUT /dispatch/settings',
  'POST /dispatch/released',
  'POST /dispatch/next-to-run',
  'POST /dispatch/permissions',
]);
declare('work.edit', 'changeRequestId', [
  'POST /change-requests/:id/run-retrospectives/',
  'POST /change-requests/:id/run-retrospectives/:retroId/follow-ups',
]);
declare('cr.process', 'changeRequestId', [
  'POST /change-requests/:id/unblock',
  'PATCH /change-requests/:id',
  'POST /change-requests/:id/reconcile',
  'POST /change-requests/:id/tickets/:ticketId/vscode-workspace',
  'POST /change-requests/:id/tickets/:ticketId/session',
  'POST /change-requests/:id/tickets/:ticketId/session/submit',
  'POST /change-requests/:id/tickets/:ticketId/session/cancel',
  'DELETE /change-requests/:id',
  'POST /change-requests/:id/start',
  'POST /change-requests/:id/restart',
  'POST /change-requests/:id/release',
  'POST /change-requests/:id/grant-rounds',
  'POST /change-requests/:id/redo',
  'POST /change-requests/:id/skip-step',
  'POST /change-requests/:id/base-conflict/items/:itemId/decision',
  'POST /change-requests/:id/base-conflict/propose',
  'POST /change-requests/:id/base-conflict/merge',
  'POST /change-requests/:id/step-ins',
]);
declare('work.control', 'changeRequestId', [
  'POST /change-requests/:id/pause',
  'POST /change-requests/:id/resume',
  'POST /change-requests/:id/cancel',
]);
declare('cr.view', 'anywhere', ['GET /change-requests/']);
declare('work.manage', 'changeRequestId', ['PATCH /change-requests/:id/areas']);
declare('cr.approve', 'ticketDecision', ['POST /change-requests/:id/tickets/:ticketId/resolve']);
declare('cr.approve', 'changeRequestId', [
  'POST /change-requests/:id/tickets/:ticketId/design-review/verdict',
  'POST /change-requests/:id/override-review',
]);
declare('cr.answer', 'changeRequestId', ['POST /change-requests/:id/asks/:askId/answers']);
declare('work.view', 'intakeId', [
  'GET /cr-intake/intakes/:id',
  'GET /cr-intake/intakes/:id/proposals/:version',
  'GET /cr-intake/intakes/:id/session/events',
  'GET /cr-intake/intakes/:id/behind',
]);
declare('work.edit', 'intakeId', [
  'POST /cr-intake/intakes/:id/answers',
  'PUT /cr-intake/intakes/:id/answers/:questionId',
  'POST /cr-intake/intakes/:id/comments',
  'POST /cr-intake/intakes/:id/messages',
  'POST /cr-intake/intakes/:id/skip',
  'POST /cr-intake/intakes/:id/continue-as-epic',
  'POST /cr-intake/intakes/:id/close',
  'POST /cr-intake/intakes/:id/cancel',
  'POST /cr-intake/intakes/:id/rerun',
  'POST /cr-intake/intakes/:id/shape',
  'POST /cr-intake/intakes/:id/resume',
]);
declare('work.edit', 'intakeApproval', ['POST /cr-intake/intakes/:id/approve']);
declare('cr.process', 'intakeId', ['PUT /cr-intake/intakes/:id/questions/:questionId/level']);
declare('work.view', 'changeRequestId', ['GET /cr-intake/by-change-request/:id']);
declare('cr.view', 'named', [
  'GET /interactive-tickets/:ticketId',
  'GET /interactive-tickets/:ticketId/context',
]);
declare('work.view', 'approval', ['GET /agent-approvals/:id']);
declare('work.edit', 'approval', [
  'POST /agent-approvals/:id/approve',
  'POST /agent-approvals/:id/reject',
  'POST /conversations/:id/approvals/:requestId/approve',
  'POST /conversations/:id/approvals/:requestId/reject',
]);
declare('work.view', 'action', ['GET /next-actions/']);
declare('work.edit', 'action', ['POST /next-actions/act']);
declare('work.view', 'owner', ['GET /attachments/']);
declare('work.view', 'attachmentId', ['GET /attachments/:id']);
declare('work.edit', 'attachmentId', ['DELETE /attachments/:id']);
declare('work.edit', 'anywhere', ['POST /target-chats/', 'POST /assist/']);
declare('work.view', 'conversationId', [
  'GET /target-chats/:id',
  'GET /target-chats/:id/session/events',
]);
declare('work.edit', 'conversationId', [
  'POST /target-chats/:id/messages',
  'POST /target-chats/:id/proposals/:proposalId/decisions',
  'DELETE /target-chats/:id',
]);

declare('cr.view', 'anywhere', ['GET /step-ins/']);
declare('cr.process', 'stepInId', [
  'DELETE /step-ins/:id',
  'POST /step-ins/:id/carry-on',
  'POST /step-ins/:id/notes',
  'POST /step-ins/:id/close',
]);
declare('cr.process', 'customer', ['DELETE /dispatch/permissions/:id']);
declare('work.view', 'customer', ['GET /work-item-proposals/']);
declare('work.view', 'workProposalId', [
  'GET /work-item-proposals/:id',
  'GET /work-item-proposals/:id/customer',
]);
declare('work.edit', 'workProposalId', [
  'POST /work-item-proposals/:id/accept',
  'POST /work-item-proposals/:id/file',
  'POST /work-item-proposals/:id/decline',
  'POST /work-item-proposals/:id/reconsider',
]);

declareSite('work.view', 'sitePerson', [
  'GET /me',
  'PUT /me/last-place',
  'GET /me/settings/conversation',
  'PUT /me/settings/conversation',
]);
declareSite('work.edit', 'sitePlace', [
  `POST ${SITE_PLACE}/requests`,
  `PATCH ${SITE_PLACE}/requests/:id`,
  `POST ${SITE_PLACE}/requests/:id/notes`,
  `POST ${SITE_PLACE}/requests/:id/files`,
]);
declareSite('cr.answer', 'sitePlace', [
  `GET ${SITE_PLACE}/requests/:id/questions`,
  `POST ${SITE_PLACE}/requests/:id/questions/answers`,
]);
declareSite('work.control', 'sitePlace', [
  `POST ${SITE_PLACE}/requests/:id/start`,
  `POST ${SITE_PLACE}/requests/:id/hold`,
  `POST ${SITE_PLACE}/requests/:id/resume`,
  `POST ${SITE_PLACE}/requests/:id/cancel`,
  `POST ${SITE_PLACE}/requests/:id/close`,
  `POST ${SITE_PLACE}/requests/:id/release`,
  `GET ${SITE_PLACE}/work-policy`,
  `PUT ${SITE_PLACE}/work-policy`,
  `GET ${SITE_PLACE}/work-proposals`,
  `POST ${SITE_PLACE}/work-proposals/:id/accept`,
  `POST ${SITE_PLACE}/work-proposals/:id/decline`,
  `POST ${SITE_PLACE}/work-proposals/:id/file`,
]);
declareSite('work.manage', 'sitePlace', [
  `PUT ${SITE_PLACE}/requests/:id/after`,
  `POST ${SITE_PLACE}/areas`,
  `PATCH ${SITE_PLACE}/areas/:id`,
  `PUT ${SITE_PLACE}/areas/:id/parent`,
  `PUT ${SITE_PLACE}/areas/:id/archive`,
]);
declareSite('work.view', 'sitePlace', [
  `GET ${SITE_PLACE}/conversations`,
  `GET ${SITE_PLACE}/conversations/:id/events`,
  `GET ${SITE_PLACE}/conversations/:id/files`,
  `GET ${SITE_PLACE}/conversations/:id/files/:fileId`,
]);
declareSite('work.edit', 'sitePlace', [
  `GET ${SITE_PLACE}/conversation`,
  `POST ${SITE_PLACE}/conversation/next`,
  `POST ${SITE_PLACE}/conversation/files`,
  `GET ${SITE_PLACE}/conversation/files`,
  `POST ${SITE_PLACE}/conversations`,
  `POST ${SITE_PLACE}/conversations/:id/messages`,
  `POST ${SITE_PLACE}/conversations/:id/answers`,
  `POST ${SITE_PLACE}/conversations/:id/proposals/:pid/accept`,
  `POST ${SITE_PLACE}/conversations/:id/proposals/:pid/dismiss`,
  `POST ${SITE_PLACE}/conversations/:id/proposals/:pid/undo`,
  `POST ${SITE_PLACE}/conversations/:id/close`,
  `POST ${SITE_PLACE}/conversations/:id/stop`,
  `PATCH ${SITE_PLACE}/conversations/:id`,
]);
declareSite('work.view', 'sitePlace', [
  `GET ${SITE_PLACE}/areas`,
  `GET ${SITE_PLACE}/components`,
  `GET ${SITE_PLACE}/requests`,
  `GET ${SITE_PLACE}/requests/similar`,
  `POST ${SITE_PLACE}/requests/related`,
  `GET ${SITE_PLACE}/requests/:id`,
  `GET ${SITE_PLACE}/requests/:id/workflow`,
  `GET ${SITE_PLACE}/requests/:id/review`,
  `GET ${SITE_PLACE}/progress/stations`,
  `GET ${SITE_PLACE}/events`,
  `GET ${SITE_PLACE}/files/:id`,
  `GET ${SITE_PLACE}/me/settings/work-list`,
  `PUT ${SITE_PLACE}/me/settings/work-list`,
]);
