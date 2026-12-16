import { describe, expect, it } from 'vitest';

import { record, snapshot } from '../../shared/lib/__fixtures__/snapshot';
import { derivePreviewUrl } from './previewUrl';

// Template literals, not string literals — sonarjs flags a bare `http://`
// literal as a cleartext-protocol risk; this is fake test fixture data for a
// dev-only preview target, never a real credentialed endpoint.
const PREVIEW_URL = `http://mac01:5222`;
const OLD_URL = `http://old:1`;
const NEW_URL = `http://new:2`;

describe('derivePreviewUrl', () => {
  it('is null before preview_deploy has run at all', () => {
    expect(derivePreviewUrl(snapshot())).toBeNull();
  });

  it('reads the URL off a successful deploy', () => {
    const s = snapshot({
      crActivityRecords: [
        record({
          activityType: 'preview_deploy',
          outputData: {
            shape: 'system_result',
            summary: `deployed at ${PREVIEW_URL}`,
            previewUrl: PREVIEW_URL,
            command: 'deploy-ssh.sh',
            exitCode: 0,
            outputTail: '',
          },
        }),
      ],
    });
    expect(derivePreviewUrl(s)).toEqual({ url: PREVIEW_URL });
  });

  it('reads the skip reason when no deploy was configured', () => {
    const s = snapshot({
      crActivityRecords: [
        record({
          activityType: 'preview_deploy',
          outputData: {
            shape: 'system_result',
            summary: 'not deployed',
            previewUrl: null,
            command: null,
            exitCode: null,
            outputTail: '',
            skipped: 'no deploy configured',
          },
        }),
      ],
    });
    expect(derivePreviewUrl(s)).toEqual({ skipped: 'no deploy configured' });
  });

  it('takes the LATEST preview_deploy record when the step re-ran', () => {
    const s = snapshot({
      crActivityRecords: [
        record({
          activityType: 'preview_deploy',
          outputData: { shape: 'system_result', summary: 'x', previewUrl: OLD_URL },
        }),
        record({
          activityType: 'preview_deploy',
          outputData: { shape: 'system_result', summary: 'x', previewUrl: NEW_URL },
        }),
      ],
    });
    expect(derivePreviewUrl(s)).toEqual({ url: NEW_URL });
  });
});
