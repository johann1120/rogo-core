import { afterEach, describe, expect, it } from 'vitest';
import { requirementsPathRel } from '../../src/change-requests/core/deliverables/index.js';
import { writeRequirements } from '../../src/change-requests/core/pipeline/requirements-writer.js';
import { startChangeRequest } from '../../src/change-requests/core/pipeline/start-change-request.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import type { Carried } from '../../src/work-tracking/core/domain/carried.js';
import { buildTestApp, resetAllPorts, seedChangeRequest } from './_setup.js';

const carried = (mergeSha: string): Carried => [
  {
    from: {
      kind: 'change_request',
      id: 'predecessor',
      displayNumber: 'CR-16',
      title: 'Capture payments',
    },
    note: 'Use the landed capture contract.',
    changeRequests: [
      {
        displayNumber: 'CR-16',
        repositoryName: 'shop',
        title: 'Capture payments',
        prUrl: 'https://example.test/pull/16',
        mergeSha,
        changed: [{ functionalAreaId: 'payments', files: 2 }],
        sameRepository: true,
        documentsPath: '_rogo/change-requests/CR-16-capture',
        brief: 'Capture payments with a receipt.',
      },
    ],
  },
];

afterEach(() => {
  resetAllPorts();
});

describe('requirements refreshed for implementation release', () => {
  it('rewrites carried facts from the latest predecessor and keeps the original brief', async () => {
    const h = buildTestApp();
    const seed = await seedChangeRequest(h, {
      requirements: '# Requirements\n\nKeep receipt lookup.',
    });
    await startChangeRequest(seed.id, { by: person('auth0|ops'), exempt: true, carried: [] });
    const cr = await getChangeRequestService().findById(seed.id);
    if (cr === null) throw new Error('missing started CR');
    const path = requirementsPathRel(cr.crNumber, cr.slug);
    await writeRequirements(cr, carried('first-merge'), true);
    expect((await getProducedDocumentRepository().latest(cr.id, path))?.content).toContain(
      'first-merge',
    );
    await writeRequirements(cr, carried('latest-merge'), true);
    const latest = (await getProducedDocumentRepository().latest(cr.id, path))?.content ?? '';
    expect(latest).toContain('Keep receipt lookup.');
    expect(latest).toContain('latest-merge');
    expect(latest).not.toContain('first-merge');
    expect(latest.match(/## Before you begin: what this comes after/g)).toHaveLength(1);
    expect(latest).toContain('https://example.test/pull/16');
  });
});
