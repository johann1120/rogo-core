import type { SiteConversationEvent } from '@rogo/site-api';
import { describe, expect, it } from 'vitest';
import {
  threadFileIdsOf,
  threadFilesOf,
} from '../../../src/agent-execution/core/assist/site-files.js';
import type { AttachmentFile } from '../../../src/work-tracking/core/ports/Attachments.port.js';

const stored = (id: string, filename: string, contentType: string, bytes = 10): AttachmentFile =>
  ({
    id,
    customerId: 'c-1',
    filename,
    contentType,
    bytes,
    sha256: 'x',
    createdBy: null,
    createdAt: new Date('2026-12-19T10:00:00Z'),
    unreferencedSince: null,
  }) as AttachmentFile;

const at = (minute: number) => `2026-12-19T10:${String(minute).padStart(2, '0')}:00.000Z`;

const events: SiteConversationEvent[] = [
  {
    type: 'message',
    seq: 1,
    at: at(1),
    id: 'm-1',
    text: 'Here',
    files: [
      { id: 'up-1', name: 'notes.md', contentType: 'text/markdown', bytes: 7, createdAt: at(1) },
    ],
  },
  {
    type: 'answer',
    seq: 2,
    at: at(2),
    id: 'a-1',
    text: 'report.md',
    file: {
      id: 'doc-1',
      key: 'report',
      name: 'report.md',
      format: 'markdown',
      version: 1,
      bytes: 5,
    },
  },
  {
    type: 'answer',
    seq: 3,
    at: at(3),
    id: 'a-2',
    text: 'report.md',
    file: {
      id: 'doc-2',
      key: 'report',
      name: 'report.md',
      format: 'markdown',
      version: 2,
      bytes: 6,
    },
  },
  { type: 'image', seq: 4, at: at(4), id: 'i-1', fileId: 'img-1', label: 'The Orders page' },
  {
    type: 'answer',
    seq: 5,
    at: at(5),
    id: 'a-3',
    text: 'Export',
    mockup: { fileId: 'mock-1', title: 'Export' },
  },
  { type: 'image', seq: 6, at: at(6), id: 'i-2', fileId: 'gone', label: 'Removed' },
] as SiteConversationEvent[];

const files = new Map([
  ['img-1', stored('img-1', 'image.png', 'image/png', 68)],
  ['mock-1', stored('mock-1', 'Export.html', 'text/html', 300)],
]);

describe('every file of a conversation', () => {
  it('asks for the image and mockup files only', () => {
    expect(threadFileIdsOf(events)).toEqual(['img-1', 'mock-1', 'gone']);
  });

  it('lists each source once, newest first, and skips a file that is gone', () => {
    expect(threadFilesOf(events, files)).toEqual([
      {
        kind: 'mockup',
        id: 'mock-1',
        name: 'Export.html',
        bytes: 300,
        title: 'Export',
        from: 'agent',
        at: at(5),
      },
      {
        kind: 'image',
        id: 'img-1',
        name: 'image.png',
        bytes: 68,
        label: 'The Orders page',
        from: 'agent',
        at: at(4),
      },
      {
        kind: 'document',
        id: 'doc-2',
        key: 'report',
        name: 'report.md',
        format: 'markdown',
        version: 2,
        bytes: 6,
        from: 'agent',
        at: at(3),
        versions: [{ id: 'doc-1', version: 1, bytes: 5, at: at(2) }],
      },
      {
        kind: 'upload',
        id: 'up-1',
        name: 'notes.md',
        bytes: 7,
        contentType: 'text/markdown',
        from: 'person',
        at: at(1),
      },
    ]);
  });
});
