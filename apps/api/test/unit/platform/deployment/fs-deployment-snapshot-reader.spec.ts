// FsDeploymentSnapshotReader (_plans/deploy-instances.md, 3.2): the snapshot file rogo-admin's agent
// writes onto the box, validated as version 1 and cached by the file's identity, over the fixture
// files in test/fixtures/deployment/.

/* eslint-disable security/detect-non-literal-fs-filename -- temp files this spec makes */

import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FsDeploymentSnapshotReader,
  parseSnapshot,
} from '../../../../src/platform/infrastructure/data/disk/deployment/FsDeploymentSnapshotReader.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/deployment',
);
const fixture = (name: string) => path.join(FIXTURES, name);

describe('FsDeploymentSnapshotReader', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'rogo-deployment-'));
    file = path.join(dir, 'deployment.json');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads a healthy snapshot, renamed to core’s shape', async () => {
    copyFileSync(fixture('healthy.json'), file);
    const read = await new FsDeploymentSnapshotReader(file).read();
    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;
    expect(read.snapshot.instance).toEqual({
      id: 'i-20261025000000-p001',
      name: 'prod-1',
      role: 'prod',
      track: 'main',
    });
    expect(read.snapshot.writtenAt).toBe('2026-10-25T12:30:00.000Z');
    expect(read.snapshot.deployed.sha).toBe('c'.repeat(40));
    expect(read.snapshot.update.state).toBe('update_available');
    expect(read.snapshot.update.target?.sha).toBe('b'.repeat(40));
    expect(read.snapshot.images.map((row) => row.position)).toEqual([40, 38, 30, 20]);
    expect(read.snapshot.images[1]).toEqual({
      buildId: 'b-20261024120000-bbbb',
      sha: 'b'.repeat(40),
      subject: 'fix: the newest build on main',
      summary: 'The newest build on main',
      builtAt: '2026-10-24T12:00:00.000Z',
      position: 38,
      eligible: true,
      latestEligible: true,
      instances: ['prod-2'],
    });
    expect(read.snapshot.images[3]?.subject).toBeNull();
    expect(read.snapshot.images[3]?.summary).toBeNull();
    expect(read.snapshot.update.target?.summary).toBe('The newest build on main');
  });

  it('reads a snapshot written before rows carried a summary as having none', async () => {
    copyFileSync(fixture('local.json'), file);
    const read = await new FsDeploymentSnapshotReader(file).read();
    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;
    expect(read.snapshot.images.map((row) => row.summary)).toEqual([null, null, null, null]);
    expect(read.snapshot.images[0]?.subject).toBe('feat: a development build not yet on main');
  });

  it('says malformed for a summary that is not a string, or longer than 200', async () => {
    const snapshot = JSON.parse(await readFile(fixture('healthy.json'), 'utf8')) as {
      images: { summary: unknown }[];
    };
    const [first] = snapshot.images;
    if (first === undefined) throw new Error('fixture has no rows');
    first.summary = 'x'.repeat(201);
    const long = parseSnapshot(JSON.stringify(snapshot));
    expect(long).toMatchObject({ kind: 'malformed' });
    expect(long.kind === 'malformed' && long.detail).toMatch(/^images\.0\.summary: /);
    first.summary = 42;
    expect(parseSnapshot(JSON.stringify(snapshot))).toMatchObject({ kind: 'malformed' });
    first.summary = 'x'.repeat(200);
    expect(parseSnapshot(JSON.stringify(snapshot)).kind).toBe('ok');
  });

  it('says missing when there is no file, or no directory', async () => {
    expect(await new FsDeploymentSnapshotReader(file).read()).toEqual({ kind: 'missing' });
    expect(
      await new FsDeploymentSnapshotReader(path.join(dir, 'admin', 'deployment.json')).read(),
    ).toEqual({ kind: 'missing' });
  });

  it('says malformed for text that is not JSON and for another version', async () => {
    copyFileSync(fixture('not-json.txt'), file);
    const notJson = await new FsDeploymentSnapshotReader(file).read();
    expect(notJson.kind).toBe('malformed');

    copyFileSync(fixture('malformed-version.json'), file);
    const otherVersion = await new FsDeploymentSnapshotReader(file).read();
    expect(otherVersion).toMatchObject({ kind: 'malformed' });
    expect(otherVersion.kind === 'malformed' && otherVersion.detail).toMatch(/^version: /);
  });

  it('says malformed for a row whose sha is not a full SHA', async () => {
    const snapshot = JSON.parse(await readFile(fixture('healthy.json'), 'utf8')) as {
      images: { sha: string }[];
    };
    const [first] = snapshot.images;
    if (first === undefined) throw new Error('fixture has no rows');
    first.sha = 'abc1234';
    const read = parseSnapshot(JSON.stringify(snapshot));
    expect(read).toMatchObject({ kind: 'malformed' });
    expect(read.kind === 'malformed' && read.detail).toMatch(/^images\.0\.sha: /);
  });

  it('ignores keys the format does not name', async () => {
    const snapshot = JSON.parse(await readFile(fixture('healthy.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(parseSnapshot(JSON.stringify({ ...snapshot, added_later: { x: 1 } })).kind).toBe('ok');
  });

  it('says unreadable for a directory and for a file over the cap', async () => {
    mkdirSync(file);
    expect((await new FsDeploymentSnapshotReader(file).read()).kind).toBe('unreadable');
    rmSync(file, { recursive: true });

    copyFileSync(fixture('healthy.json'), file);
    const read = await new FsDeploymentSnapshotReader(file, 100).read();
    expect(read).toMatchObject({ kind: 'unreadable' });
  });

  it('re-reads only a changed file, and picks up an atomic replace', async () => {
    copyFileSync(fixture('healthy.json'), file);
    const reader = new FsDeploymentSnapshotReader(file);
    const first = await reader.read();
    expect(await reader.read()).toBe(first);

    // What write-snapshot.sh does: a temp file in the same directory, then `mv`.
    const next = JSON.parse(await readFile(fixture('healthy.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    const temp = path.join(dir, '.deployment.json.tmp');
    writeFileSync(temp, JSON.stringify({ ...next, written_at: '2026-10-25T12:31:00.000Z' }));
    renameSync(temp, file);

    const second = await reader.read();
    expect(second).not.toBe(first);
    expect(second.kind === 'ok' && second.snapshot.writtenAt).toBe('2026-10-25T12:31:00.000Z');

    rmSync(file);
    expect(await reader.read()).toEqual({ kind: 'missing' });
  });
});
