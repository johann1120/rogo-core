// Holds the Temporal limits in docker/temporal/dynamicconfig.yaml at their values
// (_plans/raise-temporal-limits.md, Phase 3). An edit that drops or changes one fails here.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const MIB = 1024 * 1024;

const config = new Map(
  Object.entries(
    parse(
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- constant-derived path
      readFileSync(
        fileURLToPath(
          new URL('../../../../../docker/temporal/dynamicconfig.yaml', import.meta.url),
        ),
        'utf8',
      ),
    ) as Record<string, { value: unknown }[]>,
  ),
);

const expected: Record<string, number> = {
  'limit.blobSize.error': 3.5 * MIB,
  'limit.blobSize.warn': 2 * MIB,
  'limit.memoSize.error': 3.5 * MIB,
  'limit.memoSize.warn': 64 * 1024,
  'system.transactionSizeLimit': 8 * MIB,
  'limit.historySize.suggestContinueAsNew': 4 * MIB,
  'limit.historyCount.suggestContinueAsNew': 4096,
  'limit.historySize.error': 50 * MIB,
  'limit.historySize.warn': 10 * MIB,
  'limit.historyCount.error': 51_200,
  'limit.historyCount.warn': 10_240,
};

describe('Temporal dynamic config limits', () => {
  it.each(Object.entries(expected))('%s is %i', (key, value) => {
    expect(config.get(key)).toEqual([{ value }]);
  });

  it('keeps the blob limit under the frontend gRPC receive size of 4 MiB', () => {
    expect(config.get('limit.blobSize.error')?.[0]?.value).toBeLessThan(4 * MIB);
  });

  it('lets one transaction hold an event at the blob limit', () => {
    expect(config.get('system.transactionSizeLimit')?.[0]?.value).toBeGreaterThan(
      config.get('limit.blobSize.error')?.[0]?.value as number,
    );
  });
});
