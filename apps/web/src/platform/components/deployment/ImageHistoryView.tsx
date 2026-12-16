'use client';

// The image-history dialog's body, as a pure function of one read (_plans/deploy-instances.md,
// 4.2) — no fetching, so the states that carry the meaning are tested directly: the running row
// says **Running here** in words, a mixed api/web pair is two builds and never one highlighted
// row, a missing or stale snapshot says **Update status unavailable** with a retry, and a local
// stack says **Working tree**.
//
// A row is one deployable Rogo build (the api image, which the worker runs too, and the web
// image together), newest source revision first. Its description comes first — the admin's short
// summary, else the commit's subject, with the full subject beneath when it says more
// (_plans/central-admin/second-prod-instance-and-demo-repo.md, 4.2); the short SHA and build time
// are secondary. Read-only: nothing here deploys, rolls back or switches anything.

import type { DeploymentImageRow, DeploymentInfo, DeploymentTracks } from '@rogo/api-schemas';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { loadErrorMessage } from '@/shared/components/ui/load-error';
import { Pill } from '@/shared/components/ui/pill';
import { PropertyList, PropertyRow } from '@/shared/components/ui/property-list';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { cn } from '@/shared/lib/utils';

import {
  buildLabel,
  reasonSentence,
  shortOf,
  trackLabel,
  unknownSentence,
} from './deploymentWords';

export type HistoryLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly info: DeploymentInfo }
  | { readonly kind: 'failed'; readonly error: unknown };

export function ImageHistoryView({
  load,
  tracks,
  onTracks,
  onPage,
  onRetry,
}: {
  readonly load: HistoryLoad;
  readonly tracks: DeploymentTracks;
  readonly onTracks: (tracks: DeploymentTracks) => void;
  readonly onPage: (page: number) => void;
  readonly onRetry: () => void;
}) {
  return (
    <div
      data-testid="image-history"
      className="flex w-[min(86vw,44rem)] flex-col gap-4 text-sm"
      aria-busy={load.kind === 'loading'}
    >
      {load.kind === 'loading' && (
        <p role="status" className="text-muted-foreground">
          Loading image history…
        </p>
      )}
      {load.kind === 'failed' && (
        <Banner tone="warning" role="alert" className="flex flex-col items-start gap-2">
          <p className="font-medium">Update status unavailable</p>
          <p>{`The deployment information could not be read: ${loadErrorMessage(load.error)}`}</p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        </Banner>
      )}
      {load.kind === 'ready' && (
        <Ready
          info={load.info}
          tracks={tracks}
          onTracks={onTracks}
          onPage={onPage}
          onRetry={onRetry}
        />
      )}
    </div>
  );
}

function Ready({
  info,
  tracks,
  onTracks,
  onPage,
  onRetry,
}: {
  readonly info: DeploymentInfo;
  readonly tracks: DeploymentTracks;
  readonly onTracks: (tracks: DeploymentTracks) => void;
  readonly onPage: (page: number) => void;
  readonly onRetry: () => void;
}) {
  const track = trackLabel(info);
  const pages = Math.max(1, Math.ceil(info.page.total / info.page.size));
  const empty = info.images.length === 0 && info.runningOffPage.length === 0;
  return (
    <>
      <Summary info={info} />
      <StatusLine info={info} onRetry={onRetry} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Images, newest first</h3>
        <SegmentedControl
          aria-label="Which builds to list"
          size="sm"
          value={tracks}
          onValueChange={onTracks}
          options={[
            { value: 'own', label: `Release track: ${track}` },
            { value: 'all', label: 'All tracks' },
          ]}
        />
      </div>
      {tracks === 'all' && (
        <p className="text-xs text-muted-foreground">
          {`Builds not on ${track} are listed for context; they never make this instance read as behind.`}
        </p>
      )}
      {empty ? (
        <EmptyState
          className="px-0 py-4"
          title="No images listed"
          description={emptyDescription(info, tracks)}
        />
      ) : (
        <>
          {info.images.length > 0 && (
            <ol aria-label="Images" className="flex flex-col gap-2">
              {info.images.map((row) => (
                <ImageRow key={row.sha} row={row} info={info} />
              ))}
            </ol>
          )}
          {info.runningOffPage.length > 0 && (
            <section aria-label="Running here, not on this page" className="flex flex-col gap-2">
              <h4 className="text-xs font-medium text-muted-foreground">
                Running here, not on this page
              </h4>
              <ol className="flex flex-col gap-2">
                {info.runningOffPage.map((row) => (
                  <ImageRow key={row.sha} row={row} info={info} />
                ))}
              </ol>
            </section>
          )}
        </>
      )}
      {pages > 1 && (
        <nav aria-label="Image pages" className="flex items-center justify-between gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={info.page.number <= 1}
            onClick={() => {
              onPage(info.page.number - 1);
            }}
          >
            Newer
          </Button>
          <span className="text-xs text-muted-foreground">
            {`Page ${String(info.page.number)} of ${String(pages)}`}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!info.page.hasMore}
            onClick={() => {
              onPage(info.page.number + 1);
            }}
          >
            Older
          </Button>
        </nav>
      )}
    </>
  );
}

function emptyDescription(info: DeploymentInfo, tracks: DeploymentTracks): string {
  if (info.writtenAt === null) return 'There is no deployment snapshot to list builds from.';
  if (tracks === 'all') return 'rogo-admin has recorded no builds yet.';
  return `rogo-admin has recorded no builds on ${trackLabel(info)}.`;
}

function Summary({ info }: { readonly info: DeploymentInfo }) {
  const { instance, lastDeploy } = info;
  const deployedAt = lastDeploy?.at ?? null;
  const deployedSha = lastDeploy?.sha ?? null;
  return (
    <PropertyList aria-label="This instance">
      <PropertyRow label="Instance">
        <span>
          <span className="font-medium">{instance.name}</span>
          {instance.role !== null && (
            <span className="text-muted-foreground">{` · ${instance.role}`}</span>
          )}
        </span>
      </PropertyRow>
      <PropertyRow label="Release track">
        <span>{instance.track ?? 'Unknown'}</span>
      </PropertyRow>
      <PropertyRow label="Runs">
        <span>{runsText(info)}</span>
      </PropertyRow>
      {deployedAt !== null && (
        <PropertyRow label="Last deploy">
          <span>
            <RelativeTime iso={deployedAt} />
            {deployedSha !== null && (
              <code className="ml-2 text-xs text-muted-foreground">{shortOf(deployedSha)}</code>
            )}
          </span>
        </PropertyRow>
      )}
      {info.writtenAt !== null && (
        <PropertyRow label="Snapshot">
          <span>
            {'Written '}
            <RelativeTime iso={info.writtenAt} />
            {info.stale && <span className="text-warning"> · out of date</span>}
          </span>
        </PropertyRow>
      )}
    </PropertyList>
  );
}

function runsText(info: DeploymentInfo): string {
  const { running } = info;
  if (info.workingTree && running.apiSha === null) return 'Working tree';
  if (running.mixed) {
    // A comma between the two: a label holds a `·` of its own.
    return `API ${buildLabel(info, running.apiSha)}, web ${buildLabel(info, running.webSha)} (different builds)`;
  }
  const build = buildLabel(info, running.apiSha);
  return info.workingTree ? `Working tree at ${build}` : build;
}

function StatusLine({
  info,
  onRetry,
}: {
  readonly info: DeploymentInfo;
  readonly onRetry: () => void;
}) {
  const track = trackLabel(info);
  if (info.status === 'unavailable') {
    if (info.unavailableReason === 'working_tree') {
      return (
        <Banner tone="info" data-testid="deployment-status">
          <p className="font-medium">Working tree</p>
          <p>{`This instance ${reasonSentence('working_tree')}`}</p>
        </Banner>
      );
    }
    return (
      <Banner
        tone="warning"
        role="alert"
        data-testid="deployment-status"
        className="flex flex-col items-start gap-2"
      >
        <p className="font-medium">Update status unavailable</p>
        <p>{capitalize(reasonSentence(info.unavailableReason))}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </Banner>
    );
  }
  const workingTreeNote = info.workingTree
    ? ' This instance runs from a working tree, compared as that revision.'
    : '';
  switch (info.status) {
    case 'update_available': {
      const target = info.target;
      const what = target === null ? 'A newer build' : describe(target);
      return (
        <Banner tone="warning" data-testid="deployment-status">
          <p className="font-medium">Update available</p>
          <p>{`${what} is the newest build on ${track}.${workingTreeNote}`}</p>
        </Banner>
      );
    }
    case 'current': {
      return (
        <Banner tone="success" data-testid="deployment-status">
          <p className="font-medium">Up to date</p>
          <p>{`Running the newest build on ${track}.${workingTreeNote}`}</p>
        </Banner>
      );
    }
    case 'divergent': {
      return (
        <Banner tone="info" data-testid="deployment-status">
          <p className="font-medium">Off the release track</p>
          <p>{`The running build is not on ${track}'s line, so no update is claimed.`}</p>
        </Banner>
      );
    }
    case 'unknown': {
      return (
        <Banner tone="info" data-testid="deployment-status">
          <p className="font-medium">
            {info.running.mixed ? 'API and web run different builds' : 'Update status unknown'}
          </p>
          <p>{unknownSentence(info)}</p>
        </Banner>
      );
    }
  }
}

function describe(row: DeploymentImageRow): string {
  const description = row.summary ?? row.subject;
  return description === null ? `Build ${row.shortSha}` : `“${description}”`;
}

function capitalize(sentence: string): string {
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function ImageRow({
  row,
  info,
}: {
  readonly row: DeploymentImageRow;
  readonly info: DeploymentInfo;
}) {
  const track = trackLabel(info);
  const others = row.instances.filter((name) => name !== info.instance.name);
  // One side of a mixed pair runs this build: said, never highlighted as the running build.
  const partial = !row.runningHere && row.runningAs.length > 0;
  const headline = row.summary ?? row.subject;
  // The full subject, under a summary that shortens it.
  const detail = row.summary !== null && row.subject !== row.summary ? row.subject : null;
  return (
    <li
      data-testid="image-row"
      aria-current={row.runningHere ? 'true' : undefined}
      className={cn(
        'flex flex-col gap-1 rounded-md border p-3',
        row.runningHere && 'border-success/40 bg-success/10',
        partial && 'border-warning/30 bg-warning/10',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1 break-words font-medium">
          {headline ?? (
            <span className="font-normal italic text-muted-foreground">
              {row.buildId === null ? 'Unknown image' : `Build ${row.shortSha}`}
            </span>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-1">
          {row.runningHere && <Pill className="bg-success/15 text-success">Running here</Pill>}
          {row.runningAs.includes('api') && !row.runningHere && (
            <Pill className="bg-warning/15 text-warning">API runs this</Pill>
          )}
          {row.runningAs.includes('web') && !row.runningHere && (
            <Pill className="bg-warning/15 text-warning">Web runs this</Pill>
          )}
          {row.latestEligible && (
            <Pill className="bg-info/10 text-info">{`Latest on ${track}`}</Pill>
          )}
          {!row.eligible && row.buildId !== null && (
            <Pill className="bg-muted text-muted-foreground">{`Not on ${track}`}</Pill>
          )}
          {row.buildId === null && (
            <Pill className="bg-muted text-muted-foreground">Not in image history</Pill>
          )}
        </div>
      </div>
      {detail !== null && (
        <p data-testid="image-subject" className="break-words text-xs text-muted-foreground">
          {detail}
        </p>
      )}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <code>{row.shortSha}</code>
        {row.builtAt === null ? (
          <span>Built at an unknown time</span>
        ) : (
          <span>
            {'Built '}
            <RelativeTime iso={row.builtAt} />
          </span>
        )}
        {others.length > 0 && <span>{`Also running on ${others.join(', ')}`}</span>}
      </p>
    </li>
  );
}
