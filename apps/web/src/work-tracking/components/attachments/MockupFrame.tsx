'use client';

// The mockup's scripts run on an opaque sandbox origin. Only its bounded height escapes the
// frame; the document's CSP denies network loads and its tokens follow the application's theme.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { cn } from '@/shared/lib/utils';

import { mockupDocument, mockupHeight, mockupTokens } from './mockupDocument';

function useMockupDocument(html: string): string {
  const [tokens, setTokens] = useState('');
  useEffect(() => {
    const sync = (): void => {
      setTokens(mockupTokens());
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    const scheme =
      typeof globalThis.matchMedia === 'function'
        ? globalThis.matchMedia('(prefers-color-scheme: dark)')
        : null;
    scheme?.addEventListener('change', sync);
    return () => {
      observer.disconnect();
      scheme?.removeEventListener('change', sync);
    };
  }, []);
  return mockupDocument(html, tokens);
}

function Frame({
  srcDoc,
  title,
  full = false,
}: {
  readonly srcDoc: string;
  readonly title: string;
  readonly full?: boolean;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(320);
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>): void => {
      if (!Object.is(event.source, ref.current?.contentWindow)) return;
      const next = mockupHeight(event.data);
      if (next !== null) setHeight(next);
    };
    globalThis.addEventListener('message', receive);
    return () => {
      globalThis.removeEventListener('message', receive);
    };
  }, []);
  return (
    <iframe
      ref={ref}
      title={title}
      data-slot="mockup-frame"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      className={cn(
        'block w-full min-w-0 rounded-md border bg-background',
        full && 'h-full flex-1',
      )}
      style={full ? undefined : { height }}
    />
  );
}

export function MockupFrame({
  html,
  title,
  className,
}: {
  readonly html: string;
  readonly title: string;
  readonly className?: string;
}) {
  const srcDoc = useMockupDocument(html);
  const [open, setOpen] = useState(false);
  return (
    <span data-slot="mockup" className={cn('block min-w-0 max-w-full', className)}>
      <Frame srcDoc={srcDoc} title={title} />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mt-1 h-7 px-1 text-xs"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open full size
      </Button>
      {open &&
        createPortal(
          <Dialog
            open
            onClose={() => {
              setOpen(false);
            }}
            title={title}
            aria-label={title}
            size="full"
          >
            <div className="-m-4 flex h-[calc(90vh-2.75rem)] min-h-0 flex-col p-2">
              <Frame srcDoc={srcDoc} title={`${title} — full size`} full />
            </div>
          </Dialog>,
          document.body,
        )}
    </span>
  );
}
