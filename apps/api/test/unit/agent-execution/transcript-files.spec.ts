// Where each harness wrote a session's transcript (_plans/cr-retro/run-analysis-service.md,
// 2.3), for a normal cwd and a look-only copy's.

/* eslint-disable security/detect-non-literal-fs-filename -- a temporary data dir */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  claudeProjectSlug,
  claudeTranscriptFiles,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/transcript-files.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { createGrokLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';

const WORKTREE = '/data/rogo/source/shyfox/x/_repos/x-worktrees/cr-12-add-probe';
const LOOK_ONLY = '/data/rogo/source/shyfox/x/_repos/x-worktrees/cr-12-add-probe.look-only/7f1c';

describe('Claude Code', () => {
  it('slugs a cwd the way the SDK does', () => {
    expect(claudeProjectSlug(WORKTREE)).toBe(
      '-data-rogo-source-shyfox-x--repos-x-worktrees-cr-12-add-probe',
    );
  });

  it('cuts a long cwd at 200 characters and suffixes its hash', () => {
    const long = `/data/${'a'.repeat(300)}`;
    const slug = claudeProjectSlug(long);
    expect(slug.slice(0, 200)).toBe(`-data-${'a'.repeat(194)}`);
    expect(slug).toMatch(/^.{200}-[0-9a-z]+$/);
  });

  it.each([
    ['a worktree', WORKTREE],
    ['a look-only copy', LOOK_ONLY],
  ])('names the transcript and the session folder for %s', (_name, cwd) => {
    const files = claudeTranscriptFiles('/data/rogo/harness/claude_code', cwd, 'sid-1');
    const project = `/data/rogo/harness/claude_code/projects/${claudeProjectSlug(cwd)}`;
    expect(files).toEqual([`${project}/sid-1.jsonl`, `${project}/sid-1`]);
  });

  it('names nothing before a session exists', () => {
    expect(claudeTranscriptFiles('/c', WORKTREE, '')).toEqual([]);
  });
});

describe('the ACP harnesses', () => {
  let dataDir: string;
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it.each([
    ['a worktree', WORKTREE],
    ['a look-only copy', LOOK_ONLY],
  ])("Grok names the session's folder under %s", async (_name, cwd) => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'grok-'));
    const profile = createGrokLaunchProfile({ dataDir });
    expect(await profile.transcriptFiles?.({ sessionId: 's1', cwd })).toEqual([
      path.join(dataDir, 'harness', 'grok', 'sessions', encodeURIComponent(cwd), 's1'),
    ]);
  });

  it('Codex names the rollout of the thread, wherever its day folder is', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'codex-'));
    const day = path.join(dataDir, 'harness', 'codex', 'sessions', '2026', '10', '04');
    await mkdir(day, { recursive: true });
    const rollout = path.join(day, 'rollout-2026-10-04T10-00-00-th1.jsonl');
    await writeFile(rollout, '{}\n');
    const profile = createCodexLaunchProfile({ dataDir });
    expect(await profile.transcriptFiles?.({ sessionId: 'th1', cwd: LOOK_ONLY })).toEqual([
      rollout,
    ]);
    expect(await profile.transcriptFiles?.({ sessionId: 'other', cwd: WORKTREE })).toEqual([]);
  });
});
