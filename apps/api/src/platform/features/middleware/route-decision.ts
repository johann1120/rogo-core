import type { Request } from 'express';
import { decisionFor, type GrantView } from '../../../organization/core/ports/Grants.port.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import {
  action,
  approval,
  executionProject,
  fields,
  ids,
  kinds,
  Targets,
} from '../../core/agent-toolsets/command-access.js';
import { getSubjectCustomers } from '../../core/ports/SubjectCustomers.port.js';
import type { RouteAccess } from './route-access.js';
import { siteDecision } from './site-decision.js';

export async function routeDecision(
  view: GrantView,
  rule: RouteAccess,
  req: Request,
): Promise<200 | 403 | 404> {
  const { at, permission } = rule;
  if (at === 'sitePerson' || at === 'sitePlace') return siteDecision(view, at, permission, req);
  const read = req.method === 'GET' || req.method === 'HEAD';
  if (at === 'conversation')
    return decisionFor(
      view,
      permission,
      view.placesWith(permission).length > 0 ? 'anywhere' : null,
    );
  if (at === 'anywhere' || at === 'everything') return decisionFor(view, permission, at);
  const params = fields(req.params);
  const query = fields(req.query);
  const body = fields(req.body);
  const id = params['id'] ?? /\/change-requests\/([^/]+)\//i.exec(req.baseUrl)?.[1];
  if (at === 'approval') return approval(view, params['requestId'] ?? id, read);
  if (at === 'action') return action(view, read ? query : body, read);
  return namedTargets(view, rule, id, params, query, body);
}
async function raisedFor(
  at: string,
  id: unknown,
  params: Record<string, unknown>,
  targets: Targets,
): Promise<Permission | null | undefined> {
  if (at === 'intakeApproval' && typeof id === 'string') {
    targets.add('intakeId', id);
    return (await approvesWork(id)) ? 'work.control' : null;
  }
  if (at !== 'ticketDecision') return undefined;
  targets.add('changeRequestId', id);
  return (await releasesWork(params['ticketId'])) ? 'work.control' : null;
}
async function approvesWork(intakeId: string): Promise<boolean> {
  return (await getSubjectCustomers().fact('intake.kind', intakeId)) !== 'epic';
}
async function releasesWork(ticketId: unknown): Promise<boolean> {
  if (typeof ticketId !== 'string') return false;
  return (await getSubjectCustomers().fact('ticket.activity', ticketId)) === 'integration_review';
}
async function namedTargets(
  view: GrantView,
  { at, permission }: RouteAccess,
  id: unknown,
  params: Record<string, unknown>,
  query: Record<string, unknown>,
  body: Record<string, unknown>,
) {
  const targets = new Targets();
  targets.collect(params);
  targets.collect(query);
  targets.collect(body);
  const raised = await raisedFor(at, id, params, targets);
  const required = raised ?? permission;
  if (raised === undefined)
    switch (at) {
      case 'productWork': {
        if (!(await executionProject(id, body['projectId']))) return 404;
        break;
      }
      case 'convert': {
        targets.add('workItemId', id);
        const existing =
          typeof id === 'string' ? await getSubjectCustomers().placeOf('workItemId', id) : null;
        const expands = ids(body['projectIds']).some((project) => project !== existing?.projectId);
        return targets.check(view, required, expands);
      }
      case 'owner': {
        targets.add(kinds.get(String(query['ownerKind'])), query['ownerId']);
        break;
      }
      case 'manyCrs': {
        targets.add('changeRequestId', query['ids'] ?? body['ids']);
        break;
      }
      case 'productSubject': {
        targets.add(kinds.get(String(params['kind'])), id);
        break;
      }
      case 'create':
      case 'named':
      case 'customer': {
        break;
      }
      default: {
        targets.add(at, id);
      }
    }
  return targets.check(view, required, customerRequired(at, body['projectIds']));
}
function customerRequired(at: string, projects: unknown) {
  const whole =
    at === 'customer' ||
    ((at === 'create' || (at === 'workItemId' && projects !== undefined)) &&
      (!Array.isArray(projects) || projects.length !== 1));
  return whole;
}
