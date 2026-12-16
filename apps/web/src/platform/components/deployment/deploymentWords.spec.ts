// The badge's marker and words (_plans/deploy-instances.md, Product behavior, 3.3): the warning
// marker only for a confirmed update; a separate "cannot say" marker for every state with no
// honest comparison; none for current or a working tree; and a sentence for each.

import { describe, expect, it } from 'vitest';

import {
  deploymentInfo,
  noSnapshot,
  row,
  SHA_MID,
  SHA_NEW,
  SHA_OLD,
} from './__fixtures__/deploymentInfo';
import { badgeWords, buildLabel, reasonSentence, unknownSentence } from './deploymentWords';

describe('badgeWords', () => {
  it('marks a confirmed update, and names it by its summary', () => {
    const words = badgeWords({ kind: 'ok', info: deploymentInfo() });
    expect(words.marker).toBe('update');
    expect(words.phrase).toBe('update available');
    expect(words.tooltip).toBe('Update available: “Newest change” is ready on main.');
    // A target with no summary (an older snapshot): the update, unnamed — never its long subject.
    const unnamed = badgeWords({
      kind: 'ok',
      info: deploymentInfo({ target: row(SHA_NEW, { subject: 'feat: long — and on' }) }),
    });
    expect(unnamed.tooltip).toBe('Update available: a newer build is ready on main.');
  });

  it('marks nothing when current, and nothing before the first answer', () => {
    expect(badgeWords({ kind: 'ok', info: deploymentInfo({ status: 'current' }) }).marker).toBe(
      'none',
    );
    expect(badgeWords(null)).toMatchObject({ marker: 'none', phrase: null });
  });

  it('says working tree for a local stack, with no marker', () => {
    const words = badgeWords({
      kind: 'ok',
      info: deploymentInfo({
        workingTree: true,
        status: 'unavailable',
        unavailableReason: 'working_tree',
      }),
    });
    expect(words).toMatchObject({ marker: 'none', phrase: 'working tree' });
  });

  it('never claims up to date without a snapshot, a fresh one, or a read', () => {
    for (const reason of ['no_snapshot', 'stale_snapshot', 'malformed_snapshot'] as const) {
      const words = badgeWords({ kind: 'ok', info: noSnapshot({ unavailableReason: reason }) });
      expect(words.marker).toBe('uncertain');
      expect(words.tooltip).toMatch(/^Update status unavailable: /);
    }
    expect(badgeWords({ kind: 'failed' })).toMatchObject({
      marker: 'uncertain',
      phrase: 'update status unavailable',
    });
  });

  it('reports a mixed api and web pair as two builds', () => {
    const words = badgeWords({
      kind: 'ok',
      info: deploymentInfo({
        status: 'unknown',
        running: { apiSha: SHA_OLD, webSha: SHA_MID, webReported: true, mixed: true, known: true },
      }),
    });
    expect(words.marker).toBe('uncertain');
    expect(words.phrase).toBe('API and web run different builds');
    expect(words.tooltip).toContain('aaaaaaa');
    expect(words.tooltip).toContain('bbbbbbb');
  });

  it('keeps divergence apart from an update', () => {
    const words = badgeWords({ kind: 'ok', info: deploymentInfo({ status: 'divergent' }) });
    expect(words.marker).toBe('uncertain');
    expect(words.tooltip).toContain("not on main's line");
  });
});

describe('buildLabel and unknownSentence', () => {
  it('labels a build by its short SHA and summary where the answer lists one', () => {
    const info = deploymentInfo();
    expect(buildLabel(info, SHA_NEW)).toBe('ccccccc · Newest change');
    // No summary, not listed, or no build at all: the short SHA, or what stands in for it.
    expect(buildLabel(info, SHA_OLD)).toBe('aaaaaaa');
    expect(buildLabel(info, 'e'.repeat(40))).toBe('eeeeeee');
    expect(buildLabel(info, null)).toBe('an unidentified build');
  });

  it('names a mixed pair by their labels', () => {
    const info = deploymentInfo({
      status: 'unknown',
      running: { apiSha: SHA_MID, webSha: SHA_OLD, webReported: true, mixed: true, known: true },
    });
    expect(unknownSentence(info)).toBe(
      'The API runs bbbbbbb · Middle change and the web runs aaaaaaa: two builds, so neither is shown as running here.',
    );
  });
});

describe('reasonSentence', () => {
  it('has a sentence for every unavailable reason', () => {
    for (const reason of [
      'working_tree',
      'no_snapshot',
      'unreadable_snapshot',
      'malformed_snapshot',
      'instance_mismatch',
      'stale_snapshot',
      null,
    ] as const) {
      expect(reasonSentence(reason)).toMatch(/\.$/);
    }
  });
});
