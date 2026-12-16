// @vitest-environment jsdom
// The developer's deferred specs (developer-loop-speed-and-judge-convergence 5.4): spec files it
// wrote that its sandbox cannot run, left to the required verification script. The panel names
// them; a payload without the field shows no such section.

import { submitFileChangesSchema } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { DeveloperPanel } from './DeveloperPanel';

const FILES = [
  {
    filePath: 'apps/web/src/billing/Export.tsx',
    operation: 'create',
    isTest: false,
    summary: ['The export button.'],
  },
  {
    filePath: 'apps/web/test/e2e/billing-export.spec.ts',
    operation: 'create',
    isTest: true,
    summary: ['Clicks export and reads the file.'],
  },
];

function panel(payload: unknown) {
  return (
    <DeveloperPanel
      record={record({ activityType: 'developer', outputData: { payload } })}
      changes={undefined}
    />
  );
}

afterEach(cleanup);

describe('DeveloperPanel — deferred specs', () => {
  it('lists the specs left to verification', () => {
    const payload = submitFileChangesSchema.parse({
      summary: ['Added the export button and its browser spec.'],
      fileChanges: FILES,
      deferredSpecs: ['apps/web/test/e2e/billing-export.spec.ts'],
    });
    render(panel(payload));
    const section = screen.getByTestId('developer-deferred-specs');
    expect(section.textContent).toContain('Spec left to verification');
    expect(section.textContent).toContain('apps/web/test/e2e/billing-export.spec.ts');
  });

  it('shows no such section for a payload without deferredSpecs', () => {
    const payload = submitFileChangesSchema.parse({
      summary: ['Added the export button.'],
      fileChanges: FILES,
    });
    render(panel(payload));
    expect(screen.getByTestId('developer-panel')).toBeTruthy();
    expect(screen.queryByTestId('developer-deferred-specs')).toBeNull();
  });
});
