import { type Router as ExpressRouter, Router } from 'express';
import { activityAssignmentsRouter } from '../agent-execution/features/activity-assignments/activity-assignments.routes.js';
import {
  agentToolCallsRouter,
  questionTraceRouter,
} from '../agent-execution/features/agent-trace/agent-trace.routes.js';
import { agentsRouter } from '../agent-execution/features/agents/agents.routes.js';
import { assistRouter } from '../agent-execution/features/assist/assist.routes.js';
import { siteConversationsRouter } from '../agent-execution/features/assist/site.routes.js';
import { conversationsRouter } from '../agent-execution/features/conversations/conversations.routes.js';
import { devHostedSessionsRouter } from '../agent-execution/features/dev-hosted-sessions/dev-hosted-sessions.routes.js';
import { interactiveTicketsRouter } from '../agent-execution/features/interactive-tickets/interactive-tickets.routes.js';
import { activitiesRouter } from '../change-requests/features/activities/activities.routes.js';
import { agentInterfaceRouter } from '../change-requests/features/agent-interface/mcp.routes.js';
import { changeRequestsRouter } from '../change-requests/features/change-requests.routes.js';
import { crIntakeRouter } from '../change-requests/features/cr-intake/cr-intake.routes.js';
import { devCrIntakeRouter } from '../change-requests/features/cr-intake/dev-cr-intake.routes.js';
import { customerReleasesRouter } from '../change-requests/features/customer-releases.routes.js';
import { devChangeRequestsRouter } from '../change-requests/features/dev-change-requests.routes.js';
import { devSeedsRouter } from '../change-requests/features/dev-seeds/dev-seeds.routes.js';
import { draftFromAttachmentRouter } from '../change-requests/features/intake/draft-from-attachment.routes.js';
import { parkSuggestionRouter } from '../change-requests/features/park-suggestion.routes.js';
import { personAsksRouter } from '../change-requests/features/person-asks.routes.js';
import { previewLeasesRouter } from '../change-requests/features/preview-leases/preview-leases.routes.js';
import { runBaselinesRouter } from '../change-requests/features/run-baselines/run-baselines.routes.js';
import {
  changeRequestStepInsRouter,
  stepInsRouter,
} from '../change-requests/features/step-in/step-in.routes.js';
import { unblockRouter } from '../change-requests/features/unblock.routes.js';
import { capabilitiesRouter } from '../dispatch/features/capabilities/capabilities.routes.js';
import { dispatchRouter } from '../dispatch/features/dispatch.routes.js';
import { inFlightRouter } from '../dispatch/features/in-flight/in-flight.routes.js';
import { env } from '../env.js';
import { functionalAreasRouter } from '../governance/features/functional-areas/functional-areas.routes.js';
import { knownFactsRouter } from '../governance/features/known-facts/known-facts.routes.js';
import { modelUsesRouter } from '../models/features/model-uses/model-uses.routes.js';
import {
  modelEntriesRouter,
  providersRouter,
} from '../models/features/providers/providers.routes.js';
import { subscriptionsRouter } from '../models/features/subscriptions/subscriptions.routes.js';
import { peopleRouter } from '../organization/features/identity/people.routes.js';
import { siteMeRouter } from '../organization/features/identity/site.routes.js';
import { sitesRouter } from '../organization/features/identity/sites.routes.js';
import { systemsRouter } from '../organization/features/identity/systems.routes.js';
import { clientsRouter } from '../organization/features/org/clients.routes.js';
import { customersRouter } from '../organization/features/org/customers.routes.js';
import { productsRouter } from '../organization/features/org/products.routes.js';
import { projectsRouter } from '../organization/features/org/projects.routes.js';
import { repositoriesRouter } from '../organization/features/org/repositories.routes.js';
import { repositoryGitRouter } from '../organization/features/repository-git/repository-git.routes.js';
import { agentApprovalsRouter } from '../platform/features/agent-approvals/approvals.routes.js';
import { editorToolsRouter } from '../platform/features/agent-interface/editor.routes.js';
import { clientEventsRouter } from '../platform/features/client-events/client-events.routes.js';
import { debugRouter } from '../platform/features/debug/flight-recorder.routes.js';
import { deploymentRouter } from '../platform/features/deployment/deployment.routes.js';
import { diagnosticsRouter } from '../platform/features/diagnostics/diagnostics.routes.js';
import { invariantsRouter } from '../platform/features/invariants/invariants.routes.js';
import { mountPeople } from '../platform/features/middleware/people-routes.js';
import { SITE_PREFIX } from '../platform/features/middleware/route-access.js';
import { subjectFrame } from '../platform/features/middleware/run-frame.js';
import { nextActionsRouter } from '../platform/features/next-actions/next-actions.routes.js';
import { notificationsRouter } from '../platform/features/notifications/notifications.routes.js';
import { operatorRouter } from '../platform/features/operator/operator.routes.js';
import { preferencesRouter } from '../platform/features/preferences/preferences.routes.js';
import { settingsRouter } from '../platform/features/settings/settings.routes.js';
import { siteSettingsRouter } from '../platform/features/site-settings/site.routes.js';
import { systemStatusRouter } from '../platform/features/system-status/system-status.routes.js';
import { triageRouter } from '../platform/features/triage/triage.routes.js';
import { productRouter } from '../product/features/product/product.routes.js';
import { siteProductRouter } from '../product/features/product/site.routes.js';
import { siteControlsRouter } from '../product/features/product/site-controls.routes.js';
import { siteWritesRouter } from '../product/features/product/site-writes.routes.js';
import { botHooksRouter } from '../run-insights/features/bot-hooks/bot-hooks.routes.js';
import { botToolsRouter } from '../run-insights/features/bot-tools/mcp.routes.js';
import { runAnalysisRouter } from '../run-insights/features/run-analysis/run-analysis.routes.js';
import { crRunAuditRouter } from '../run-insights/features/run-audit/run-audit.routes.js';
import {
  crRunRetrospectivesRouter,
  runFindingsRouter,
  runRetrospectivesRouter,
} from '../run-insights/features/run-retrospectives/run-retrospectives.routes.js';
import { workAgentInterfaceRouter } from '../work-tracking/features/agent-interface/mcp.routes.js';
import { attachmentsRouter } from '../work-tracking/features/attachments/attachments.routes.js';
import { targetChatRouter } from '../work-tracking/features/target-chat/target-chat.routes.js';
import { aidsRouter } from '../work-tracking/features/work-items/aids.routes.js';
import { workItemChangeRequestsRouter } from '../work-tracking/features/work-items/change-requests.routes.js';
import {
  choicesRouter,
  tenantsRouter,
} from '../work-tracking/features/work-items/choices.routes.js';
import { forwardedQuestionsRouter } from '../work-tracking/features/work-items/forwarded-questions.routes.js';
import { workItemProposalsRouter } from '../work-tracking/features/work-items/proposals.routes.js';
import { workItemsRouter } from '../work-tracking/features/work-items/work-items.routes.js';

export function buildSiteRouter(): ExpressRouter {
  const router = Router();
  mountPeople(router, SITE_PREFIX, siteMeRouter);
  mountPeople(router, SITE_PREFIX, siteSettingsRouter);
  mountPeople(router, SITE_PREFIX, siteConversationsRouter);
  mountPeople(router, SITE_PREFIX, siteProductRouter);
  mountPeople(router, SITE_PREFIX, siteWritesRouter);
  mountPeople(router, SITE_PREFIX, siteControlsRouter);
  return router;
}

export function buildApiRouter(): ExpressRouter {
  const router = Router();
  // The resource a request is about, in its log frame (run-logging 0.3): each owner's path names
  // its own id, so an unrelated `:id` never reads as a change request.
  router.use('/change-requests/:id', subjectFrame('changeRequestId'));
  router.use('/change-requests/:id/tickets/:ticketId', subjectFrame('ticketId', 'ticketId'));
  router.use('/work-items/:id', subjectFrame('workItemId'));
  router.use('/interactive-tickets/:ticketId', subjectFrame('ticketId', 'ticketId'));
  mountPeople(router, '/me/preferences', preferencesRouter);
  mountPeople(router, '/product', productRouter);
  mountPeople(router, '/clients', clientsRouter, true);
  mountPeople(router, '/customers', customersRouter, true);
  mountPeople(router, '/products', productsRouter, true);
  mountPeople(router, '/projects', projectsRouter, true);
  // A repository's git settings — not the frozen org CRUD beside it.
  mountPeople(router, '/repositories', repositoryGitRouter);
  mountPeople(router, '/repositories', customerReleasesRouter);
  mountPeople(router, '/repositories', repositoriesRouter, true);
  mountPeople(router, '/agents', agentsRouter);
  // Providers and model entries (_plans/llm-provider-design): the rows a run
  // is routed through, edited and recorded, never deleted.
  mountPeople(router, '/providers', providersRouter);
  mountPeople(router, '/model-entries', modelEntriesRouter);
  // Model uses (_plans/jev/jev-pilots-implementation.md 2.11): the model each place that calls
  // one directly asks, and its fallbacks.
  mountPeople(router, '/model-uses', modelUsesRouter);
  // The settings registry (_plans/settings-registry/settings-registry.md, 4.1): every declared
  // setting per scope, its overrides set and reset by a person, and their history.
  mountPeople(router, '/settings', settingsRouter);
  // The operator's own plans on the harnesses that reach their vendor
  // themselves (_plans/subscription-fallback): settings, cooldowns, leases.
  mountPeople(router, '/subscriptions', subscriptionsRouter);
  // Preview leases (_plans/rogo-preview-cap-and-build.md, 3.5): the operator's release.
  mountPeople(router, '/preview-leases', previewLeasesRouter);
  // What each workflow step usually costs, takes and how many rounds it runs
  // (_plans/activity-view-rework/implementation-plan.md, 5.1). A person's only.
  mountPeople(router, '/run-baselines', runBaselinesRouter);
  mountPeople(router, '/activities', activitiesRouter);
  mountPeople(router, '/activity-assignments', activityAssignmentsRouter);
  // Each repository's functional areas from the functional area store — the
  // one route every picker and list reads them from.
  mountPeople(router, '/functional-areas', functionalAreasRouter);
  // The known facts a change request's refuted claims proposed, which a person accepts or declines
  // on its page, and those flagged for retirement (verified-review-cycle 10).
  mountPeople(router, '/known-facts', knownFactsRouter);
  // Work items (_plans/initiatives-and-epics/detailed-design-stage1.md), in the
  // Postgres schema `work_tracking`. `choices` and `aids` are mounted before the
  // work item routes, whose `/:id` would otherwise take them.
  mountPeople(router, '/tenants', tenantsRouter);
  // The work tracking agent interface (_plans/work-tracking-agent-interface.md, 2.2): MCP tools
  // for Rogo's operations System, before the work item routes so `/:id` never takes the path.
  mountPeople(router, '/work-items/agent-interface', workAgentInterfaceRouter);
  mountPeople(router, '/work-items/choices', choicesRouter);
  mountPeople(router, '/work-items/aids', aidsRouter);
  // A work item's change requests and the work item of a CR (stage 2, chunk
  // 4d): before the work item routes, whose `/:id` would take
  // `/by-change-requests`.
  mountPeople(router, '/work-items', workItemChangeRequestsRouter);
  mountPeople(router, '/work-items', forwardedQuestionsRouter);
  mountPeople(router, '/work-items', workItemsRouter);
  // A System's proposed work items, which a person accepts, declines, reconsiders or files
  // (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.5).
  mountPeople(router, '/work-item-proposals', workItemProposalsRouter);
  // The Dashboard (stage 3, chunk 6): every change request in flight for a
  // customer and every open intake, and what touches each functional area.
  // It owns no data; it reads what the other features publish.
  mountPeople(router, '/in-flight', inFlightRouter);
  // The Dispatcher (stage 4, 7c): what runs next, what overlaps, what is out of date.
  mountPeople(router, '/dispatch', dispatchRouter);
  // The systems that may call (stage 4, 11): the Systems page's list, add and edit. What a
  // system itself reaches is `middleware/systems.ts`'s, over this whole router.
  // A System's hooks (_plans/cr-retro/improvement-bot.md, 2.5): before the systems routes, for
  // reading order — `/:id/hooks` is theirs either way.
  mountPeople(router, '/systems/:id/hooks', botHooksRouter);
  // The bots' toolset (_plans/cr-retro/improvement-bot.md, phase 4): Rogo's MCP server for Systems.
  mountPeople(router, '/mcp', botToolsRouter);
  // The editor way in (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.3): the Rogo tools a person
  // reads from their own Claude Code or Codex session, through the `rogo-mcp` bridge. A person's only.
  mountPeople(router, '/agent-tools', editorToolsRouter);
  mountPeople(router, '/people', peopleRouter);
  mountPeople(router, '/sites', sitesRouter);
  mountPeople(router, '/systems', systemsRouter);
  // One functional area across repositories (stage 4, 10).
  mountPeople(router, '/capabilities', capabilitiesRouter);
  // system-processing-status — "can this system process work", with every
  // failed check named and a link to where it is fixed. Read by the shell on
  // every page, and reachable while the system is `down`.
  mountPeople(router, '/system-status', systemStatusRouter);
  // Which instance this is and how its running build compares with the images rogo-admin built
  // (_plans/deploy-instances.md, 3.2): read from the snapshot file the admin wrote onto the box,
  // never from the admin. Read-only, and not part of the system status.
  mountPeople(router, '/deployment', deploymentRouter);
  // The CR's run audit (_plans/cr-retro/run-audit-service.md, 5.1), before the change request
  // routes so `/:id/run-audit` is its.
  mountPeople(router, '/change-requests/:id/run-audit', crRunAuditRouter);
  // Run retrospectives (_plans/cr-retro/run-retrospective-service.md), before the change request
  // routes so `/:id/run-retrospectives` is theirs.
  mountPeople(router, '/change-requests/:id/run-retrospectives', crRunRetrospectivesRouter);
  // A retrospective's findings (a person decides, a bot proposes) and the bots' feed, read and ask.
  mountPeople(router, '/run-findings', runFindingsRouter);
  mountPeople(router, '/run-retrospectives', runRetrospectivesRouter);
  // The Run Analysis Service (_plans/cr-retro/run-analysis-service.md, 7.3, 8.1): questions about
  // runs and their answers, and conversations about runs.
  mountPeople(router, '/runs', runAnalysisRouter);
  // The change request agent interface (_plans/change-request-agent-interface.md, 1.2): MCP tools
  // for Rogo's operations System, before the change request routes so `/:id` never takes the path.
  mountPeople(router, '/change-requests/agent-interface', agentInterfaceRouter);
  // The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.4).
  mountPeople(router, '/change-requests', parkSuggestionRouter);
  // `unblock_cr` and who paused it, for the CR page (_plans/dispatcher-keeps-work-moving.md 4.2).
  mountPeople(router, '/change-requests', unblockRouter);
  mountPeople(router, '/change-requests', changeRequestsRouter);
  // A person stepping into a running step (_plans/mvp-rework/04-join-any-session.md).
  mountPeople(router, '/change-requests', changeRequestStepInsRouter);
  // A run's asks of the person (_plans/mvp-rework/05-asking-the-person.md).
  mountPeople(router, '/change-requests', personAsksRouter);
  mountPeople(router, '/step-ins', stepInsRouter);
  mountPeople(router, '/change-requests', agentToolCallsRouter);
  mountPeople(router, '/agent-trace', questionTraceRouter);
  // Stage 2 chunk 4e — change request intake: a work item shaped into the
  // change requests that do it.
  mountPeople(router, '/cr-intake', crIntakeRouter);
  mountPeople(router, '/interactive-tickets', interactiveTicketsRouter);
  // Agent approvals (_plans/change-request-agent-interface.md, 2.3): a person opens an agent's
  // gated request, approves or rejects it. A person's only.
  mountPeople(router, '/agent-approvals', agentApprovalsRouter);
  // Next actions (_docs/features/next-actions.md): what can be done with anything that waits, and
  // the one act a person sends from any page. A person's only.
  mountPeople(router, '/next-actions', nextActionsRouter);
  mountPeople(router, '/notifications', notificationsRouter, true);
  mountPeople(router, '/client-events', clientEventsRouter);
  // Phase 2 debug/diagnosis surfaces (D4 + B3). Read-only; behind /api auth
  // until E1 gates them with healthAuth + redaction for customer-facing use.
  mountPeople(router, '/diagnostics', diagnosticsRouter, true);
  mountPeople(router, '/debug', debugRouter, true);
  // J4 — on-demand invariant oracle (read-model consistency).
  mountPeople(router, '/debug/invariants', invariantsRouter, true);
  // K1 — on-demand read-only triage: verdict + typed evidence bundle for a CR.
  mountPeople(router, '/debug/triage', triageRouter, true);
  // K2 — the Operator: propose a fix, approve/deny it. Approve is the only path
  // that ACTS; approval-by-default. E1 must gate this before any prod exposure.
  mountPeople(router, '/operator', operatorRouter, true);
  // Files pasted, dropped or picked where text is written (_plans/target-chat-and-attachments.md,
  // 1.2). The upload's raw body is its route's own, behind auth and the default deny.
  mountPeople(router, '/attachments', attachmentsRouter);
  // Conversations about a target — a form draft — whose proposals a person accepts
  // (_plans/target-chat-and-attachments.md, 3.5).
  mountPeople(router, '/target-chats', targetChatRouter);
  // The base conversation's one route set, for every purpose (_plans/mvp-rework/02-base-conversation.md, A4).
  mountPeople(router, '/conversations', conversationsRouter);
  // Ask, every start of it — "Ask about this CR" among them (_plans/intake-reruns-and-ask-about-
  // intake.md, 4.4): its open; the rest is the base conversation's.
  mountPeople(router, '/assist', assistRouter);
  // New request's draft from an attached file (`POST /intake/draft-from-attachment`).
  mountPeople(router, '/intake', draftFromAttachmentRouter);
  // Dev-only mounts: the routes simply do not exist in production.
  if (env.NODE_ENV !== 'production') {
    // cr:test seeds (_plans/cr-test-seeds.md).
    mountPeople(router, '/dev/seeds', devSeedsRouter);
    // Stage 2 chunk 4c — a CR made the way intake makes one, for the test
    // harnesses and dev (every CR needs an intake result to start).
    router.use('/dev/change-requests/:id', subjectFrame('changeRequestId'));
    mountPeople(router, '/dev/change-requests', devChangeRequestsRouter);
    // Chunk 4e — an intake started with the harness's agents.
    mountPeople(router, '/dev/cr-intake', devCrIntakeRouter);
    // Park a hosted session now, for the specs that prove what follows a park
    // (_plans/mvp-rework/02-base-conversation.md, B2).
    mountPeople(router, '/dev/hosted-sessions', devHostedSessionsRouter);
  }
  return router;
}
