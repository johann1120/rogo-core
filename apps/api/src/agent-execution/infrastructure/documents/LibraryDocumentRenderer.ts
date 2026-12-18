import { errorMessage } from '@rogo/api-schemas/primitives';
import { csvRows } from '../../core/assist/csv.js';
import {
  type DocumentRenderer,
  DocumentRenderFailed,
  RENDERED_MAX_BYTES,
  type RenderedFormat,
} from '../../core/ports/DocumentRenderer.port.js';
import { docxDocument } from './docx-document.js';
import { htmlDocument } from './html-document.js';
import { markdownBlocks } from './markdown-blocks.js';
import { pdfDocument } from './pdf-document.js';
import { xlsxDocument } from './xlsx-document.js';

export class LibraryDocumentRenderer implements DocumentRenderer {
  async render(format: RenderedFormat, source: string, name: string): Promise<Buffer> {
    let out: Buffer;
    try {
      out = await this.rendered(format, source, name);
    } catch (error) {
      throw new DocumentRenderFailed(`The ${format} could not be made: ${errorMessage(error)}`);
    }
    if (out.byteLength > RENDERED_MAX_BYTES)
      throw new DocumentRenderFailed(`The ${format} is larger than 5 MB; make it shorter.`);
    return out;
  }

  private rendered(format: RenderedFormat, source: string, name: string): Promise<Buffer> {
    switch (format) {
      case 'html': {
        return Promise.resolve(Buffer.from(htmlDocument(markdownBlocks(source), name), 'utf8'));
      }
      case 'docx': {
        return docxDocument(markdownBlocks(source), name);
      }
      case 'pdf': {
        return pdfDocument(markdownBlocks(source), name);
      }
      case 'xlsx': {
        return xlsxDocument(csvRows(source), name);
      }
    }
  }
}
