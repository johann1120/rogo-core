import { expect, it } from 'vitest';
import type { DatabaseDiagnostics } from '../../src/platform/core/runtime-diagnostics/DatabaseDiagnostics.js';

export function runtimeDatabaseDiagnosticsContract(
  name: string,
  create: () => Promise<{
    diagnostics: DatabaseDiagnostics;
    collections(): number;
    close(): Promise<void>;
  }>,
): void {
  it(`${name}: snapshots stay bounded, reads start no SQL, and stopping refuses late collection`, async () => {
    const fixture = await create();
    try {
      expect(fixture.diagnostics.read().status).toBe('missing');
      expect(fixture.collections()).toBe(0);
      await fixture.diagnostics.sample();
      const snapshot = fixture.diagnostics.read();
      expect(snapshot.status).toBe('fresh');
      expect(snapshot.value?.applicationPool.max).toBeGreaterThan(0);
      expect(snapshot.value?.diagnosticsPool.max).toBe(1);
      expect(snapshot.value?.transactions.details?.length ?? 0).toBeLessThanOrEqual(10);
      for (let i = 0; i < 5; i++) fixture.diagnostics.read();
      expect(fixture.collections()).toBe(1);
      fixture.diagnostics.stop();
      await fixture.diagnostics.sample();
      expect(fixture.diagnostics.read().status).toBe('disabled');
      expect(fixture.collections()).toBe(1);
    } finally {
      fixture.diagnostics.stop();
      await fixture.close();
    }
  });
}
