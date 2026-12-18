export const RENDERED_FORMATS = ['html', 'docx', 'pdf', 'xlsx'] as const;
export type RenderedFormat = (typeof RENDERED_FORMATS)[number];

export const RENDERED_MAX_BYTES = 5 * 1024 * 1024;

export class DocumentRenderFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentRenderFailed';
  }
}

export interface DocumentRenderer {
  render(format: RenderedFormat, source: string, name: string): Promise<Buffer>;
}

let implementation: DocumentRenderer | undefined;

export function registerDocumentRenderer(renderer: DocumentRenderer): void {
  implementation = renderer;
}

export function findDocumentRenderer(): DocumentRenderer | undefined {
  return implementation;
}

export function getDocumentRenderer(): DocumentRenderer {
  if (!implementation) throw new Error('DocumentRenderer not wired');
  return implementation;
}

export function resetDocumentRenderer(): void {
  implementation = undefined;
}
