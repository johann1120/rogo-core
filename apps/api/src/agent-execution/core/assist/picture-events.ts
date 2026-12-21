import { wireframeViewSchema } from '@rogo/api-schemas';
import {
  siteDiagramSchema,
  siteImagePayloadSchema,
  siteMockupSchema,
  siteWorkActivitySchema,
} from '@rogo/site-api';
export const SITE_COMPARISON_EVENT = 'site.comparison';
export const SITE_IMAGE_EVENT = 'site.image';
export const SITE_ACTIVITY_EVENT = 'site.activity';
export const SITE_DIAGRAM_EVENT = 'site.diagram';
export const SITE_MOCKUP_EVENT = 'site.mockup';
export const PICTURE_EVENTS = {
  [SITE_COMPARISON_EVENT]: wireframeViewSchema,
  [SITE_IMAGE_EVENT]: siteImagePayloadSchema,
  [SITE_ACTIVITY_EVENT]: siteWorkActivitySchema,
  [SITE_DIAGRAM_EVENT]: siteDiagramSchema,
  [SITE_MOCKUP_EVENT]: siteMockupSchema,
};
