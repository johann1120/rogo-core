// @vitest-environment jsdom
//
// The Null agent's designs, rendered: every Mermaid fence their `design.md` carries goes through
// Mermaid's own parser (_plans/high-level-design/plan.md, 6.4). The Null payloads are what every
// hermetic e2e run commits, so a diagram the generator draws for them that GitHub could not draw
// fails here first. Under jsdom, like `high-level-design-mermaid.spec.ts`: `mermaid.parse` needs a
// DOM.

import mermaid from 'mermaid';
import { describe, expect, it } from 'vitest';

import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { renderDesignDocs } from '../../../src/change-requests/core/activities/solution-design/renderers.js';
import type { ContractScenario } from '../../../src/change-requests/core/structured-contract/index.js';

function designMd(scenario: ContractScenario): string {
  const docs = renderDesignDocs({
    crNumber: 1,
    crSlug: 'null',
    crTitle: 'Null',
    revision: null,
    payload: nullDesignPayload(scenario, ['R1', 'R2']),
    today: '2026-10-11',
    coChange: { partners: [], commitsScanned: 0 },
    degraded: false,
  });
  const doc = docs.find((d) => d.relativePath.endsWith('/design/design.md'));
  if (doc === undefined) throw new Error('no design.md rendered');
  return doc.content;
}

// The `## High-level design` section, up to the next `## `.
function highLevelSection(markdown: string): string {
  const start = markdown.indexOf('\n## High-level design\n');
  if (start === -1) throw new Error('no High-level design section');
  const next = markdown.indexOf('\n## ', start + 1);
  return markdown.slice(start + 1, next === -1 ? markdown.length : next);
}

// Every Mermaid fence's source, in order: an opening run of backticks, `mermaid`, and the same
// run closing it.
function fences(markdown: string): string[] {
  return [...markdown.matchAll(/^(`{3,})mermaid\n([\s\S]*?)\n\1$/gm)].map(
    (match) => match[2] ?? '',
  );
}

describe("the Null designs' design.md", () => {
  it('full opens with the high-level design: a feature, one change map drawn as a flowchart', async () => {
    const md = designMd('full');
    expect(md.indexOf('## High-level design')).toBeLessThan(md.indexOf('## Context'));
    const section = highLevelSection(md);
    expect(section).toContain('**Profile:** feature · medium');
    const diagrams = fences(section);
    expect(diagrams).toHaveLength(1);
    const types = await Promise.all(
      diagrams.map(async (diagram) => (await mermaid.parse(diagram)).diagramType),
    );
    expect(types).toEqual(['flowchart-v2']);
  });

  it('minimal opens with the high-level design: a small ui change, one before/after table', () => {
    const section = highLevelSection(designMd('minimal'));
    expect(section).toContain('**Profile:** ui · small');
    expect(section).toContain('### The summary line');
    expect(fences(section)).toEqual([]);
    expect(section).toMatch(/\n\| .+ \|\n\| --- /);
  });

  it.each([
    'full',
    'minimal',
  ] as const)('every Mermaid fence in the %s design.md parses', async (scenario) => {
    // The parser is not a no-op.
    await expect(mermaid.parse('flowchart LR\n  A[[[ -->')).rejects.toThrow();
    for (const diagram of fences(designMd(scenario))) {
      await expect(mermaid.parse(diagram)).resolves.toBeTruthy();
    }
  });
});
