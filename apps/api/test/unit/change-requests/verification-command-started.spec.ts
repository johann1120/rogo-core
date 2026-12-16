// A running system step shows which check it is on (_plans/cr-assist-tool-limits.md, 3.1): the
// verification runner logs `verification.command.started` at info before each check, beside the
// `verification.command` line it writes when the check ends — started before finished, check by
// check, the run's frame adding the attempt's `activityRecordId`.

/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { getLogger } from '../../../src/logger.js';
import { withRunContext } from '../../../src/run-context.js';
import { framed } from '../../_helpers/framed-logger.js';

let root: string;
const savedPath = process.env['PATH'];

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-verify-started-'));
  const bin = path.join(root, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'npm'), '#!/bin/sh\necho "fake-npm $*"\nexit 0\n');
  await chmod(path.join(bin, 'npm'), 0o755);
  process.env['PATH'] = `${bin}${path.delimiter}${savedPath ?? ''}`;
});

afterAll(async () => {
  process.env['PATH'] = savedPath;
  await rm(root, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('verification.command.started (3.1)', () => {
  it('each check logs started at info before its finished line, with the attempt’s record id', async () => {
    const dir = path.join(root, 'wt');
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'f', version: '1.0.0', scripts: { lint: 'l', test: 't' } }),
    );
    const lines: { msg: string; fields: Record<string, unknown> }[] = [];
    vi.spyOn(getLogger(), 'info').mockImplementation(
      framed((fields, msg) => {
        lines.push({ msg, fields });
      }) as unknown as ReturnType<typeof getLogger>['info'],
    );
    await withRunContext({ activityRecordId: 'rec-verify', changeRequestId: 'cr-1' }, () =>
      new ChildProcessVerificationRunner().verify(dir, { install: false }),
    );
    const verification = lines.filter((l) => l.msg.startsWith('verification.command'));
    expect(verification.map((l) => [l.msg, l.fields['name']])).toEqual([
      ['verification.command.started', 'lint'],
      ['verification.command', 'lint'],
      ['verification.command.started', 'test'],
      ['verification.command', 'test'],
    ]);
    expect(verification[0]?.fields).toMatchObject({
      name: 'lint',
      command: 'npm run lint',
      activityRecordId: 'rec-verify',
      changeRequestId: 'cr-1',
    });
  });
});
