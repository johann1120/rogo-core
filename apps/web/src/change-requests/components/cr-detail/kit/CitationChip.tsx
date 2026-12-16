'use client';

// The ONLY way a citation's path:line is rendered as clickable UI — click it
// to see the actual cited code, not just its address. Fetches the file
// fresh (`GET /:id/file`) rather than reusing `useFileDialog` (built around
// `/changes`' per-phase diffs): a citation is evidence read from the repo,
// often a file no phase has touched — there is no diff to reuse.

import { useEffect, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { correlatedFetch } from '@/shared/lib/correlation';
import { FileDialog } from './FileDialog';

export function CitationChip({
  path,
  line,
  crId,
  apiUrl,
  accessToken,
}: {
  readonly path: string;
  readonly line: number | undefined;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    correlatedFetch(`${apiUrl}/api/change-requests/${crId}/file?path=${encodeURIComponent(path)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      credentials: 'include',
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('fetch failed');
        const body = (await res.json()) as { data: { content: string | null } };
        if (!cancelled) setContent(body.data.content ?? 'Not found in the worktree.');
      })
      .catch(() => {
        if (!cancelled) setContent('Could not load this file.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, apiUrl, crId, path, accessToken]);

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-auto p-0 font-mono text-xs text-info"
        onClick={() => {
          setOpen(true);
        }}
      >
        {path}
        {line === undefined ? '' : `:${String(line)}`}
      </Button>
      {open && (
        <FileDialog
          open
          onClose={() => {
            setOpen(false);
          }}
          path={path}
          content={content ?? 'Loading…'}
          {...(line === undefined ? {} : { scrollToLine: line })}
        />
      )}
    </>
  );
}
