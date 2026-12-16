'use client';

// The instance's name beside the logo, on every page, and the image history behind it
// (_plans/deploy-instances.md, Product behavior, 4.1-4.2): **`prod-1`**, with a compact warning
// marker only when an update is confirmed, and a separate, quieter one wherever no honest
// comparison exists. No SHA, description or timestamp in the collapsed view; the marker's tooltip
// names a confirmed update by the admin's short summary when the build has one (`badgeWords`).
//
// The browser reads `GET /api/deployment` itself, after the shell has rendered, so reading the
// snapshot never holds the page up. It reads again on every navigation, every minute while the
// page is visible and on coming back to it, so a snapshot the admin rewrites after a new build
// changes the marker without this instance being redeployed.
//
// The name shows before the api answers when the deployer handed the web one
// (ROGO_INSTANCE_NAME, `initialName`); the api's answer — which falls back to ROGO_STACK — then
// stands. Read-only: the dialog deploys, rolls back and switches nothing.

import type { DeploymentInfo } from '@rogo/api-schemas';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { fetchDeployment } from '@/platform/lib/deploymentClient';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { type BadgeRead, badgeWords, type MarkerKind } from './deploymentWords';
import { ImageHistory } from './ImageHistory';

// How often a visible page re-reads the snapshot.
export const DEPLOYMENT_REFRESH_MS = 60_000;

export function InstanceBadge({
  webSha,
  initialName,
}: {
  // The web server's own DEPLOY_SHA, passed on as `webSha` (3.3).
  readonly webSha: string | undefined;
  readonly initialName: string | undefined;
}) {
  const api = useBrowserApi();
  const pathname = usePathname();
  const [read, setRead] = useState<BadgeRead | null>(null);
  // The last name the api gave: kept through a failed re-read, so the name never disappears.
  const [name, setName] = useState<string | undefined>(initialName);
  // Bumped by the timer and by the page becoming visible again.
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(false);

  const answered = useCallback((info: DeploymentInfo) => {
    setRead({ kind: 'ok', info });
    setName(info.instance.name);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `pathname` and `tick` are the triggers — a navigation, the minute timer or the page coming back reads again
  useEffect(() => {
    const controller = new AbortController();
    fetchDeployment(api, { webSha }, { signal: controller.signal }).then(
      (info) => {
        if (!controller.signal.aborted) answered(info);
      },
      () => {
        if (!controller.signal.aborted) setRead({ kind: 'failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, webSha, pathname, tick, answered]);

  useEffect(() => {
    const visible = (): boolean => document.visibilityState === 'visible';
    const timer = setInterval(() => {
      if (visible()) setTick((t) => t + 1);
    }, DEPLOYMENT_REFRESH_MS);
    const onVisibility = (): void => {
      if (visible()) setTick((t) => t + 1);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const words = badgeWords(read);
  const shown = name ?? (read?.kind === 'failed' ? 'Instance' : null);
  const label = [
    `Instance ${shown ?? ''}`.trim(),
    ...(words.phrase === null ? [] : [words.phrase]),
  ].join(', ');

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        data-testid="instance-badge"
        data-marker={words.marker}
        aria-haspopup="dialog"
        aria-label={`${label}. Open image history`}
        title={words.tooltip}
        className="h-7 gap-1.5 px-2 font-medium text-muted-foreground hover:text-foreground"
        onClick={() => {
          setOpen(true);
        }}
      >
        {shown === null ? (
          <span aria-hidden="true" className="inline-block h-3 w-12 rounded-sm bg-muted" />
        ) : (
          <span className="max-w-[12rem] truncate">{shown}</span>
        )}
        <Marker kind={words.marker} tooltip={words.tooltip} />
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title={`Instance ${shown ?? ''}`.trim()}
        aria-label="Image history"
      >
        {open ? <ImageHistory webSha={webSha} onRead={answered} /> : null}
      </Dialog>
    </>
  );
}

// Shape as well as color: a filled dot for a confirmed update, an empty ring for "cannot say".
function Marker({ kind, tooltip }: { readonly kind: MarkerKind; readonly tooltip: string }) {
  if (kind === 'none') return null;
  return (
    <span
      data-testid={kind === 'update' ? 'update-marker' : 'uncertain-marker'}
      title={tooltip}
      aria-hidden="true"
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        kind === 'update' ? 'bg-warning' : 'border border-muted-foreground/70',
      )}
    />
  );
}
