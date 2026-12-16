import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { materializeCrFixture } from '../_helpers/projected-cr-fixture.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../integration/_setup.js';
import { describeDraftStartClaims } from './DraftStartClaims.contract.js';

describeDraftStartClaims('FakeChangeRequestService', () => {
  const h = buildTestApp();
  const port = getChangeRequestService();
  return Promise.resolve({
    port,
    seed: async (raw, canonical, startedBy) => {
      const cr = await port.create(
        { repositoryId: TEST_IDS.repositoryId, title: 'Original', requirements: 'Brief' },
        null,
      );
      h.store.changeRequests.set(cr.id, { ...cr, status: raw, startedBy: startedBy ?? null });
      if (canonical === null) h.store.crProjections.delete(cr.id);
      else
        h.store.crProjections.set(
          cr.id,
          materializeCrFixture({ crId: cr.id, status: canonical }).projection,
        );
      return cr.id;
    },
    row: (id) => {
      const cr = h.store.changeRequests.get(id);
      if (cr === undefined) throw new Error('missing fixture');
      return Promise.resolve({ title: cr.title, startedBy: cr.startedBy ?? null });
    },
    dispose: () => {
      resetAllPorts();
      return Promise.resolve();
    },
  });
});
