import type { z } from 'zod';
import { siteAreasReplySchema } from './areas.js';
import { siteEventsQuerySchema, siteEventsReplySchema } from './events.js';
import { meReplySchema, siteLastPlaceSchema } from './me.js';
import { siteStationsReplySchema, siteWorkflowReplySchema } from './progress.js';
import {
  siteRelatedBodySchema,
  siteRelatedReplySchema,
  siteRequestReplySchema,
  siteRequestsQuerySchema,
  siteRequestsReplySchema,
  siteSimilarQuerySchema,
  siteSimilarReplySchema,
} from './requests.js';
import {
  sitePlaceQuerySchema,
  workListSettingsReplySchema,
  workListSettingsSchema,
} from './settings.js';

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
  file: {
    method: 'GET',
    path: `${SITE_PLACE_PATH}/files/:id`,
    query: sitePlaceQuerySchema,
    reply: null,
  },
} as const satisfies Record<string, SiteRoute>;

export type SiteRouteName = keyof typeof SITE_ROUTES;
