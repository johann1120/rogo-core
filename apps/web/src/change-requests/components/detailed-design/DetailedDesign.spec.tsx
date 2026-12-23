// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { DetailedDesign } from './DetailedDesign';
import { fromDetailedDesign, partNamesOf } from './view-model';

const payload = {
  depth: 'standard',
  summary: ['Adds the export route.', 'Stores the export job.'],
  files: [
    {
      path: 'apps/api/src/export/route.ts',
      status: 'new',
      areas: ['api'],
      components: ['P1'],
      change: ['Serves GET /export.', 'Checks the session.'],
    },
    {
      path: 'apps/api/src/export/store.ts',
      status: 'existing',
      areas: ['api'],
      components: ['P2'],
      change: [],
    },
    { path: 'README.md', status: 'removed', areas: ['unmapped'], change: ['Drops the old note.'] },
  ],
  interfaceChanges: [{ name: 'GET /export', change: 'New route.', citations: [] }],
  dataModelChanges: [{ name: 'export_jobs', change: 'New table.', citations: [] }],
  otherArtifacts: [
    { kind: 'setting', name: 'EXPORT_LIMIT', change: ['Caps rows.'], components: [], areas: [] },
  ],
  verification: [
    {
      requirementId: 'R1',
      method: 'test',
      specs: ['a.spec.ts', 'b.spec.ts'],
      cases: ['caps an export at the limit'],
    },
    { requirementId: 'R2', method: 'inspection', specs: [] },
  ],
  weakestPoints: [{ text: 'Large exports may time out.' }],
  diagrams: [],
  openQuestions: [],
};

const highLevel = { components: [{ key: 'P1', name: 'Exporter' }] };

describe('fromDetailedDesign', () => {
  it('groups the files by area, biggest first, with the parts each serves by name', () => {
    const model = fromDetailedDesign(payload, {
      areaLabel: (id) => `Area ${id}`,
      partName: partNamesOf(highLevel),
    });
    expect(model?.counts).toEqual({ new: 1, changed: 1, removed: 1 });
    expect(model?.areas.map((a) => [a.title, a.files.map((f) => f.name), a.parts])).toEqual([
      ['Area api', ['route.ts', 'store.ts'], ['Exporter', 'P2']],
      ['Outside the mapped areas', ['README.md'], []],
    ]);
    expect(model?.areas[0]?.files[0]).toMatchObject({
      dir: 'apps/api/src/export/',
      does: 'Serves GET /export.',
    });
    expect(model?.lead).toBe('Adds the export route.');
    expect(model?.touches.map((t) => [t.kind, t.change])).toEqual([
      ['interface', 'New route.'],
      ['stored data', 'New table.'],
      ['setting', 'Caps rows.'],
    ]);
    expect(model?.watch).toEqual(['Large exports may time out.']);
  });

  it('is null for a payload without files', () => {
    expect(fromDetailedDesign({ summary: ['x'] })).toBeNull();
    expect(fromDetailedDesign(null)).toBeNull();
  });
});

describe('DetailedDesign', () => {
  afterEach(cleanup);

  it('draws the lead, the stats, the areas, the touch points, the proof and what to watch', () => {
    const model = fromDetailedDesign(payload, { partName: partNamesOf(highLevel) });
    if (model === null) throw new Error('no model');
    render(<DetailedDesign model={model} />);
    expect(screen.getByText('Adds the export route.')).toBeTruthy();
    const stats = screen.getByTestId('dd-stats');
    expect(within(stats).getByText('+1')).toBeTruthy();
    expect(within(stats).getByText('−1')).toBeTruthy();
    expect(within(stats).getByText('1/2')).toBeTruthy();
    expect(screen.getAllByTestId('dd-area')).toHaveLength(2);
    expect(screen.getByRole('img', { name: /api: 2 files/ })).toBeTruthy();
    expect(screen.getByText('Exporter')).toBeTruthy();
    expect(screen.getByText('GET /export')).toBeTruthy();
    expect(screen.getByText('EXPORT_LIMIT')).toBeTruthy();
    expect(within(screen.getByTestId('dd-proof')).getByText('R1 · test · 2 specs')).toBeTruthy();
    expect(screen.getByText('Large exports may time out.')).toBeTruthy();
    expect(screen.queryByText(/open question/)).toBeNull();
  });

  it('leaves out every section with nothing to say', () => {
    const model = fromDetailedDesign({
      files: [{ path: 'a.ts', status: 'existing', areas: ['api'], change: [] }],
    });
    if (model === null) throw new Error('no model');
    render(<DetailedDesign model={model} />);
    expect(screen.getAllByTestId('dd-stat')).toHaveLength(2);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Touch points' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'How it is proven' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Watch' })).toBeNull();
  });
});
