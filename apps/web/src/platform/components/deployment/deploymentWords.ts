// What the instance badge and the image-history dialog say about a deployment answer
// (_plans/deploy-instances.md, Product behavior and 3.3). Pure, so the words that carry the
// meaning — the marker is never color alone — are tested once, here.

import type {
  DeploymentImageRow,
  DeploymentInfo,
  DeploymentUnavailableReason,
} from '@rogo/api-schemas';

// The badge's compact marker: `update` only for a confirmed update; `uncertain` wherever no
// honest comparison exists (no or a stale snapshot, a build it cannot place, a mixed pair, a
// failed read); nothing when it is current, or a working tree with nothing to compare.
export type MarkerKind = 'update' | 'uncertain' | 'none';

// The badge's last read: answered, or failed (no answer, or one of another shape). A read not
// answered yet is null where this is taken.
export type BadgeRead =
  | { readonly kind: 'ok'; readonly info: DeploymentInfo }
  | { readonly kind: 'failed' };

export interface BadgeWords {
  readonly marker: MarkerKind;
  // A short phrase for the button's accessible name, after the instance name; null says nothing.
  readonly phrase: string | null;
  // The tooltip: what the marker means, in a sentence.
  readonly tooltip: string;
}

const UNAVAILABLE = 'Update status unavailable';

export function trackLabel(info: DeploymentInfo): string {
  return info.instance.track ?? 'its release track';
}

export function badgeWords(read: BadgeRead | null): BadgeWords {
  if (read === null) {
    return { marker: 'none', phrase: null, tooltip: 'Reading the deployment information…' };
  }
  if (read.kind === 'failed') {
    return {
      marker: 'uncertain',
      phrase: 'update status unavailable',
      tooltip: `${UNAVAILABLE}: the deployment information could not be read.`,
    };
  }
  const { info } = read;
  const track = trackLabel(info);
  switch (info.status) {
    case 'update_available': {
      const summary = info.target?.summary ?? null;
      return {
        marker: 'update',
        phrase: 'update available',
        tooltip:
          summary === null
            ? `Update available: a newer build is ready on ${track}.`
            : `Update available: “${summary}” is ready on ${track}.`,
      };
    }
    case 'current': {
      return {
        marker: 'none',
        phrase: info.workingTree ? 'working tree, up to date' : 'up to date',
        tooltip: `Up to date: running the newest build on ${track}.`,
      };
    }
    case 'divergent': {
      return {
        marker: 'uncertain',
        phrase: 'running build is off its release track',
        tooltip: `The running build is not on ${track}'s line, so no update is claimed.`,
      };
    }
    case 'unknown': {
      return {
        marker: 'uncertain',
        phrase: info.running.mixed ? 'API and web run different builds' : 'update status unknown',
        tooltip: unknownSentence(info),
      };
    }
    case 'unavailable': {
      if (info.unavailableReason === 'working_tree') {
        return {
          marker: 'none',
          phrase: 'working tree',
          tooltip: 'Working tree: this instance runs from a working tree, not an image.',
        };
      }
      return {
        marker: 'uncertain',
        phrase: 'update status unavailable',
        tooltip: `${UNAVAILABLE}: ${reasonSentence(info.unavailableReason)}`,
      };
    }
  }
}

export function unknownSentence(info: DeploymentInfo): string {
  const { running } = info;
  if (running.mixed) {
    return `The API runs ${buildLabel(info, running.apiSha)} and the web runs ${buildLabel(info, running.webSha)}: two builds, so neither is shown as running here.`;
  }
  if (!running.known) {
    return `The running build (${shortOf(running.apiSha)}) is not in rogo-admin's image history.`;
  }
  return `rogo-admin's history cannot place the running build on ${trackLabel(info)}.`;
}

// A build named where a sentence mentions it: `1d6a1aa · <summary>` when the answer lists that
// build with a summary, else its short SHA alone.
export function buildLabel(info: DeploymentInfo, sha: string | null): string {
  const summary = sha === null ? null : (rowOf(info, sha)?.summary ?? null);
  return summary === null ? shortOf(sha) : `${shortOf(sha)} · ${summary}`;
}

function rowOf(info: DeploymentInfo, sha: string): DeploymentImageRow | undefined {
  return [
    ...info.images,
    ...info.runningOffPage,
    ...(info.target === null ? [] : [info.target]),
  ].find((row) => row.sha === sha);
}

export function reasonSentence(reason: DeploymentUnavailableReason | null): string {
  switch (reason) {
    case 'working_tree': {
      return 'this instance runs from a working tree, not an immutable image, so there is nothing to compare.';
    }
    case 'no_snapshot': {
      return 'rogo-admin has not written a deployment snapshot for this instance.';
    }
    case 'unreadable_snapshot': {
      return 'the deployment snapshot rogo-admin wrote cannot be read.';
    }
    case 'malformed_snapshot': {
      return 'the deployment snapshot is not in a format Rogo reads.';
    }
    case 'instance_mismatch': {
      return 'the deployment snapshot names another instance.';
    }
    case 'stale_snapshot': {
      return 'the deployment snapshot is out of date, so the builds below may not be current.';
    }
    case null: {
      return 'no comparison is available.';
    }
  }
}

// A full SHA's first seven, or what stands in for a side with no identified build.
export function shortOf(sha: string | null): string {
  return sha === null ? 'an unidentified build' : sha.slice(0, 7);
}
