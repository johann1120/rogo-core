import { siteAgentFileFormatSchema } from '@rogo/site-api';
import { describe, expect, it } from 'vitest';
import {
  FILE_FORMATS,
  fileFormatOf,
} from '../../../src/agent-execution/core/assist/site-file-formats.js';
import { RENDERED_FORMATS } from '../../../src/agent-execution/core/ports/DocumentRenderer.port.js';

const byText = (a: string, b: string) => a.localeCompare(b);

describe('site file formats', () => {
  it('has one entry for every format the site API names', () => {
    expect([...FILE_FORMATS.keys()].toSorted(byText)).toEqual(
      [...siteAgentFileFormatSchema.options].toSorted(byText),
    );
  });

  it.each([
    ...FILE_FORMATS.values(),
  ])('$format has an extension, a type and its source', (entry) => {
    expect(entry.extension).toMatch(/^\.[a-z]+$/);
    expect(entry.contentType).toMatch(/^[a-z]+\/[\w.+-]+$/);
    expect(['markdown', 'table']).toContain(entry.source);
  });

  it('renders every format that is not its own source, and each renderer once', () => {
    const rendered = [...FILE_FORMATS.values()].filter((entry) => entry.renderer !== null);
    expect(rendered.map((entry) => entry.renderer ?? '').toSorted(byText)).toEqual(
      [...RENDERED_FORMATS].toSorted(byText),
    );
    expect(fileFormatOf('markdown').renderer).toBeNull();
    expect(fileFormatOf('csv').renderer).toBeNull();
    expect(fileFormatOf('xlsx').source).toBe('table');
    expect(fileFormatOf('pdf').source).toBe('markdown');
  });
});
