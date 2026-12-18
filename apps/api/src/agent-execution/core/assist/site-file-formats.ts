import type { SiteAgentFileFormat } from '@rogo/site-api';
import type { RenderedFormat } from '../ports/DocumentRenderer.port.js';

export type FileSource = 'markdown' | 'table';

export interface FileFormat {
  readonly format: SiteAgentFileFormat;
  readonly extension: string;
  readonly contentType: string;
  readonly source: FileSource;
  readonly renderer: RenderedFormat | null;
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const FILE_FORMATS: ReadonlyMap<SiteAgentFileFormat, FileFormat> = new Map(
  (
    [
      {
        format: 'markdown',
        extension: '.md',
        contentType: 'text/markdown',
        source: 'markdown',
        renderer: null,
      },
      {
        format: 'csv',
        extension: '.csv',
        contentType: 'text/csv',
        source: 'table',
        renderer: null,
      },
      {
        format: 'html',
        extension: '.html',
        contentType: 'text/html',
        source: 'markdown',
        renderer: 'html',
      },
      {
        format: 'docx',
        extension: '.docx',
        contentType: DOCX,
        source: 'markdown',
        renderer: 'docx',
      },
      {
        format: 'pdf',
        extension: '.pdf',
        contentType: 'application/pdf',
        source: 'markdown',
        renderer: 'pdf',
      },
      { format: 'xlsx', extension: '.xlsx', contentType: XLSX, source: 'table', renderer: 'xlsx' },
    ] satisfies FileFormat[]
  ).map((entry) => [entry.format, entry]),
);

export function fileFormatOf(format: SiteAgentFileFormat): FileFormat {
  const found = FILE_FORMATS.get(format);
  if (found === undefined) throw new Error(`No file format ${format}`);
  return found;
}
