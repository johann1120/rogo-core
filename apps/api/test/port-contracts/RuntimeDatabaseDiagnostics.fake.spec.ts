import { DatabaseDiagnostics } from '../../src/platform/core/runtime-diagnostics/DatabaseDiagnostics.js';
import { runtimeDatabaseDiagnosticsContract } from './RuntimeDatabaseDiagnostics.contract.js';

runtimeDatabaseDiagnosticsContract('Fake database diagnostics source', () => {
  let collections = 0;
  const pool = { applicationName: 'fake/application', max: 10, total: 1, idle: 1, waiting: 0 };
  const diagnostics = new DatabaseDiagnostics({
    source: {
      sample: () => {
        collections++;
        return Promise.resolve({
          applicationPool: pool,
          diagnosticsPool: { ...pool, max: 1, applicationName: 'fake/diagnostics' },
          transactions: { count: 0, idleCount: 0, oldestMs: 0, oldestIdleMs: 0, details: [] },
        });
      },
    },
  });
  return Promise.resolve({
    diagnostics,
    collections: () => collections,
    close: () => Promise.resolve(),
  });
});
