import { wireframeViewSchema } from '@rogo/api-schemas';
import {
  siteDiagramSchema,
  siteImagePayloadSchema,
  siteMockupSchema,
  siteWorkActivitySchema,
} from '@rogo/site-api';
import { createElement, type ReactNode } from 'react';
import type { ZodType } from 'zod';
import { MermaidView } from '@/change-requests/components/high-level-design/MermaidView';
import { Wireframe } from '@/change-requests/components/high-level-design/Wireframe';
import { AttachmentImage } from '@/work-tracking/components/attachments/AttachmentImage';
import { registerPurposeEvent } from '../conversation/purposeEvents';
import { ActivityChart } from './ActivityChart';

function picture<T>(
  name: string,
  schema: ZodType<T>,
  render: (value: T) => ReactNode,
  purposes = ['assist'],
) {
  for (const purpose of purposes) {
    registerPurposeEvent<T>(purpose, name, {
      fold: (payload) => schema.safeParse(payload).data ?? null,
      render,
    });
  }
}

const chats = ['assist', 'target_chat'];
picture(
  'site.diagram',
  siteDiagramSchema,
  ({ title, source }) =>
    createElement(
      'figure',
      { className: 'min-w-0 space-y-2' },
      title && createElement('figcaption', { className: 'text-sm font-medium' }, title),
      createElement(MermaidView, { source, label: title || 'Diagram' }),
    ),
  chats,
);
picture(
  'site.comparison',
  wireframeViewSchema,
  (view) => createElement(Wireframe, { view }),
  chats,
);
picture('site.mockup', siteMockupSchema, ({ fileId, title }) =>
  createElement(AttachmentImage, { id: fileId, alt: title }),
);
picture('site.image', siteImagePayloadSchema, ({ fileId, label }) =>
  createElement(AttachmentImage, { id: fileId, alt: label }),
);
picture(
  'site.activity',
  siteWorkActivitySchema.refine((value) => Date.parse(value.since) < Date.parse(value.until)),
  (activity) => createElement(ActivityChart, { activity }),
);
