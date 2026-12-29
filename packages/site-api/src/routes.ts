import type { z } from 'zod';
import { siteAreasReplySchema } from './areas.js';
import { siteComponentsReplySchema } from './components.js';
import {
  siteCloseReplySchema,
  siteControlBodySchema,
  siteControlReplySchema,
  siteWorkPolicyBodySchema,
  siteWorkPolicyReplySchema,
} from './controls.js';
import {
  siteAnswersBodySchema,
  siteConversationEventsQuerySchema,
  siteConversationEventsReplySchema,
  siteConversationFilesReplySchema,
  siteConversationOpenBodySchema,
  siteConversationReplySchema,
  siteConversationsQuerySchema,
  siteConversationsReplySchema,
  siteConversationUpdateBodySchema,
  siteConversationUploadQuerySchema,
  siteDoneReplySchema,
  siteMessageBodySchema,
  siteMessageReplySchema,
  siteThreadFilesReplySchema,
} from './conversations.js';
import { siteEventsQuerySchema, siteEventsReplySchema } from './events.js';
import { meReplySchema, siteLastPlaceSchema } from './me.js';
import { siteStationsReplySchema, siteWorkflowReplySchema } from './progress.js';
import {
  siteWorkProposalAcceptBodySchema,
  siteWorkProposalDeclineBodySchema,
  siteWorkProposalReplySchema,
  siteWorkProposalRetryBodySchema,
  siteWorkProposalsReplySchema,
} from './proposals.js';
import {
  siteRelatedBodySchema,
  siteRelatedReplySchema,
  siteRequestReplySchema,
  siteRequestsQuerySchema,
  siteRequestsReplySchema,
  siteSimilarQuerySchema,
  siteSimilarReplySchema,
} from './requests.js';
import { siteIntakeReviewReplySchema } from './review.js';
import {
  siteConversationSettingsReplySchema,
  siteConversationSettingsSchema,
  sitePlaceQuerySchema,
  workListSettingsReplySchema,
  workListSettingsSchema,
} from './settings.js';

import {
  siteAddFileQuerySchema,
  siteAddNoteBodySchema,
  siteArchiveAreaBodySchema,
  siteAreaReplySchema,
  siteCreateAreaBodySchema,
  siteCreatedRequestReplySchema,
  siteCreateRequestBodySchema,
  siteEditRequestBodySchema,
  siteFileReplySchema,
  siteMoveAreaBodySchema,
  siteNoteReplySchema,
  siteOrderBodySchema,
  siteQuestionAnswersBodySchema,
  siteRenameAreaBodySchema,
  siteRequestQuestionsReplySchema,
} from './writes.js';

export interface SiteRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query?: z.ZodType;
  body?: z.ZodType;
  reply: z.ZodType | null;
}

export const SITE_API_PREFIX = '/site/v1';
export const SITE_PLACE_PATH = '/products/:productId';

export const SITE_ROUTES = {
  me: { method: 'GET', path: '/me', reply: meReplySchema },
  rememberPlace: { method: 'PUT', path: '/me/last-place', body: siteLastPlaceSchema, reply: null },
  conversationSettings: {
    method: 'GET',
    path: '/me/settings/conversation',
    reply: siteConversationSettingsReplySchema,
  },
  saveConversationSettings: {
    method: 'PUT',
    path: '/me/settings/conversation',
    body: siteConversationSettingsSchema,
    reply: siteConversationSettingsReplySchema,
  },
  workListSettings: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/me/settings/work-list`,
    query: sitePlaceQuerySchema,
    reply: workListSettingsReplySchema,
  },
  saveWorkListSettings: {
    method: 'PUT',
    path: `${SITE_PLACE_PATH}/me/settings/work-list`,
    query: sitePlaceQuerySchema,
    body: workListSettingsSchema,
    reply: workListSettingsReplySchema,
  },
  areas: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/areas`,
    query: sitePlaceQuerySchema,
    reply: siteAreasReplySchema,
  },
  components: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/components`,
    query: sitePlaceQuerySchema,
    reply: siteComponentsReplySchema,
  },
  requests: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/requests`,
    query: siteRequestsQuerySchema,
    reply: siteRequestsReplySchema,
  },
  request: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/requests/:id`,
    query: sitePlaceQuerySchema,
    reply: siteRequestReplySchema,
  },
  similarRequests: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/requests/similar`,
    query: siteSimilarQuerySchema,
    reply: siteSimilarReplySchema,
  },
  relatedRequests: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/related`,
    query: sitePlaceQuerySchema,
    body: siteRelatedBodySchema,
    reply: siteRelatedReplySchema,
  },
  requestWorkflow: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/requests/:id/workflow`,
    query: sitePlaceQuerySchema,
    reply: siteWorkflowReplySchema,
  },
  intakeReview: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/requests/:id/review`,
    query: sitePlaceQuerySchema,
    reply: siteIntakeReviewReplySchema,
  },
  progressStations: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/progress/stations`,
    query: sitePlaceQuerySchema,
    reply: siteStationsReplySchema,
  },
  events: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/events`,
    query: siteEventsQuerySchema,
    reply: siteEventsReplySchema,
  },
  openConversation: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations`,
    query: sitePlaceQuerySchema,
    body: siteConversationOpenBodySchema,
    reply: siteConversationReplySchema,
  },
  conversation: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/conversation`,
    query: sitePlaceQuerySchema,
    reply: siteConversationReplySchema,
  },
  nextConversation: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversation/next`,
    query: sitePlaceQuerySchema,
    reply: siteConversationReplySchema,
  },
  conversations: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/conversations`,
    query: siteConversationsQuerySchema,
    reply: siteConversationsReplySchema,
  },
  sendConversationMessage: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations/:id/messages`,
    query: sitePlaceQuerySchema,
    body: siteMessageBodySchema,
    reply: siteMessageReplySchema,
  },
  answerConversation: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations/:id/answers`,
    query: sitePlaceQuerySchema,
    body: siteAnswersBodySchema,
    reply: siteDoneReplySchema,
  },
  conversationEvents: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/conversations/:id/events`,
    query: siteConversationEventsQuerySchema,
    reply: siteConversationEventsReplySchema,
  },
  acceptProposal: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations/:id/proposals/:pid/accept`,
    query: sitePlaceQuerySchema,
    reply: siteDoneReplySchema,
  },
  dismissProposal: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations/:id/proposals/:pid/dismiss`,
    query: sitePlaceQuerySchema,
    reply: siteDoneReplySchema,
  },
  undoProposal: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations/:id/proposals/:pid/undo`,
    query: sitePlaceQuerySchema,
    reply: siteDoneReplySchema,
  },
  closeConversation: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations/:id/close`,
    query: sitePlaceQuerySchema,
    reply: siteDoneReplySchema,
  },
  updateConversation: {
    method: 'PATCH',
    path: `${SITE_PLACE_PATH}/conversations/:id`,
    query: sitePlaceQuerySchema,
    body: siteConversationUpdateBodySchema,
    reply: siteConversationReplySchema,
  },
  stopConversation: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversations/:id/stop`,
    query: sitePlaceQuerySchema,
    reply: siteDoneReplySchema,
  },
  createRequest: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests`,
    query: sitePlaceQuerySchema,
    body: siteCreateRequestBodySchema,
    reply: siteCreatedRequestReplySchema,
  },
  editRequest: {
    method: 'PATCH',
    path: `${SITE_PLACE_PATH}/requests/:id`,
    query: sitePlaceQuerySchema,
    body: siteEditRequestBodySchema,
    reply: siteCreatedRequestReplySchema,
  },
  addNote: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/notes`,
    query: sitePlaceQuerySchema,
    body: siteAddNoteBodySchema,
    reply: siteNoteReplySchema,
  },
  addFile: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/files`,
    query: siteAddFileQuerySchema,
    reply: siteFileReplySchema,
  },
  orderRequest: {
    method: 'PUT',
    path: `${SITE_PLACE_PATH}/requests/:id/after`,
    query: sitePlaceQuerySchema,
    body: siteOrderBodySchema,
    reply: null,
  },
  questions: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/requests/:id/questions`,
    query: sitePlaceQuerySchema,
    reply: siteRequestQuestionsReplySchema,
  },
  answerQuestions: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/questions/answers`,
    query: sitePlaceQuerySchema,
    body: siteQuestionAnswersBodySchema,
    reply: siteRequestQuestionsReplySchema,
  },
  startRequest: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/start`,
    query: sitePlaceQuerySchema,
    body: siteControlBodySchema,
    reply: siteControlReplySchema,
  },
  holdRequest: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/hold`,
    query: sitePlaceQuerySchema,
    body: siteControlBodySchema,
    reply: siteControlReplySchema,
  },
  resumeRequest: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/resume`,
    query: sitePlaceQuerySchema,
    body: siteControlBodySchema,
    reply: siteControlReplySchema,
  },
  cancelRequest: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/cancel`,
    query: sitePlaceQuerySchema,
    body: siteControlBodySchema,
    reply: siteControlReplySchema,
  },
  releaseRequest: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/release`,
    query: sitePlaceQuerySchema,
    body: siteControlBodySchema,
    reply: siteControlReplySchema,
  },
  closeRequest: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/requests/:id/close`,
    query: sitePlaceQuerySchema,
    body: siteControlBodySchema,
    reply: siteCloseReplySchema,
  },
  workPolicy: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/work-policy`,
    reply: siteWorkPolicyReplySchema,
  },
  saveWorkPolicy: {
    method: 'PUT',
    path: `${SITE_PLACE_PATH}/work-policy`,
    body: siteWorkPolicyBodySchema,
    reply: siteWorkPolicyReplySchema,
  },
  workProposals: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/work-proposals`,
    reply: siteWorkProposalsReplySchema,
  },
  acceptWorkProposal: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/work-proposals/:id/accept`,
    body: siteWorkProposalAcceptBodySchema,
    reply: siteWorkProposalReplySchema,
  },
  declineWorkProposal: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/work-proposals/:id/decline`,
    body: siteWorkProposalDeclineBodySchema,
    reply: siteWorkProposalReplySchema,
  },
  retryWorkProposal: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/work-proposals/:id/file`,
    body: siteWorkProposalRetryBodySchema,
    reply: siteWorkProposalReplySchema,
  },
  createArea: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/areas`,
    query: sitePlaceQuerySchema,
    body: siteCreateAreaBodySchema,
    reply: siteAreaReplySchema,
  },
  renameArea: {
    method: 'PATCH',
    path: `${SITE_PLACE_PATH}/areas/:id`,
    query: sitePlaceQuerySchema,
    body: siteRenameAreaBodySchema,
    reply: siteAreaReplySchema,
  },
  moveArea: {
    method: 'PUT',
    path: `${SITE_PLACE_PATH}/areas/:id/parent`,
    query: sitePlaceQuerySchema,
    body: siteMoveAreaBodySchema,
    reply: siteAreaReplySchema,
  },
  archiveArea: {
    method: 'PUT',
    path: `${SITE_PLACE_PATH}/areas/:id/archive`,
    query: sitePlaceQuerySchema,
    body: siteArchiveAreaBodySchema,
    reply: siteAreaReplySchema,
  },
  uploadConversationFile: {
    method: 'POST',
    path: `${SITE_PLACE_PATH}/conversation/files`,
    query: siteConversationUploadQuerySchema,
    reply: siteFileReplySchema,
  },
  conversationFiles: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/conversation/files`,
    reply: siteConversationFilesReplySchema,
  },
  file: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/files/:id`,
    query: sitePlaceQuerySchema,
    reply: null,
  },
  threadFiles: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/conversations/:id/files`,
    query: sitePlaceQuerySchema,
    reply: siteThreadFilesReplySchema,
  },
  threadFile: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/conversations/:id/files/:fileId`,
    query: sitePlaceQuerySchema,
    reply: null,
  },
} as const satisfies Record<string, SiteRoute>;

export type SiteRouteName = keyof typeof SITE_ROUTES;
