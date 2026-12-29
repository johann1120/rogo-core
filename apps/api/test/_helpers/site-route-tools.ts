import type { SITE_ROUTES } from '@rogo/site-api';

export type SiteRouteName = keyof typeof SITE_ROUTES;

export interface SiteRouteGroup {
  readonly reason: string;
  readonly routes: readonly SiteRouteName[];
  readonly tools: readonly string[];
}

export const SITE_ROUTE_GROUPS: readonly SiteRouteGroup[] = [
  {
    reason: 'Who the site’s person is, and how the site’s pages look for them.',
    routes: [
      'me',
      'rememberPlace',
      'conversationSettings',
      'saveConversationSettings',
      'workListSettings',
      'saveWorkListSettings',
    ],
    tools: [],
  },
  {
    reason: 'A site person’s own chat with Rogo: the session is itself the chat.',
    routes: [
      'openConversation',
      'conversation',
      'nextConversation',
      'conversations',
      'sendConversationMessage',
      'answerConversation',
      'conversationEvents',
      'acceptProposal',
      'dismissProposal',
      'undoProposal',
      'closeConversation',
      'updateConversation',
      'stopConversation',
      'uploadConversationFile',
      'conversationFiles',
      'threadFiles',
      'threadFile',
    ],
    tools: [],
  },
  {
    reason: 'An event stream that keeps the site’s pages live.',
    routes: ['events'],
    tools: [],
  },
  {
    reason: 'Core reads the same product, areas and requests with its own tools.',
    routes: [
      'areas',
      'components',
      'requests',
      'request',
      'similarRequests',
      'relatedRequests',
      'requestWorkflow',
      'intakeReview',
      'progressStations',
      'questions',
      'file',
    ],
    tools: [
      'product_tree',
      'work_items_list',
      'explain_work_item',
      'similar_work',
      'work_chain',
      'explain_cr',
      'explain_intake',
      'intake_read',
      'file_read',
    ],
  },
  {
    reason: 'Core files, edits, orders and answers a request with its own tools.',
    routes: [
      'createRequest',
      'editRequest',
      'addNote',
      'addFile',
      'orderRequest',
      'answerQuestions',
    ],
    tools: [
      'product_work_create',
      'edit_work_item',
      'attachment_add',
      'order_after',
      'intake_answer',
      'intake_comment',
    ],
  },
  {
    reason: 'Core controls the change request and the work item behind a request.',
    routes: [
      'startRequest',
      'holdRequest',
      'resumeRequest',
      'cancelRequest',
      'releaseRequest',
      'closeRequest',
    ],
    tools: ['start_cr', 'pause_cr', 'resume_cr', 'cancel_cr', 'act', 'mark_done'],
  },
  {
    reason: 'Core decides the same proposals on its own tools.',
    routes: ['workProposals', 'acceptWorkProposal', 'declineWorkProposal', 'retryWorkProposal'],
    tools: ['work_item_proposals'],
  },
  {
    reason: 'Core edits the same areas with its own tools.',
    routes: ['createArea', 'renameArea', 'moveArea', 'archiveArea'],
    tools: ['area_create', 'area_rename', 'area_reparent', 'area_archive'],
  },
  {
    reason: 'What the site’s people may start and release is set only there, by a site person.',
    routes: ['workPolicy', 'saveWorkPolicy'],
    tools: [],
  },
];
