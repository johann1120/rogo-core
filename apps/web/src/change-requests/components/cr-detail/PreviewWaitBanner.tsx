// `preview_deploy` waits for a preview slot (_plans/rogo-preview-cap-and-build.md,
// 4.4): every lease in this environment is held, and the step continues by
// itself when one frees. Names the CRs holding them, each a link to its page.
// Read from the snapshot's `previewWait` — live holders, so a fresh tab says
// the same as the live overlay.

import Link from 'next/link';
import { Fragment } from 'react';

import { Banner } from '@/shared/components/ui/banner';

import type { PreviewWait } from '../../lib/snapshotTypes';
import { changeRequestHref } from '../ChangeRequestRef';

export function PreviewWaitBanner({ wait }: { readonly wait: PreviewWait }) {
  const n = wait.holders.length;
  return (
    <Banner tone="info" data-testid="preview-wait">
      Waiting for a preview slot — {n} of {wait.max} in use
      {n > 0 && (
        <>
          {' ('}
          {wait.holders.map((h, i) => (
            <Fragment key={h.changeRequestId}>
              {i > 0 && ', '}
              <Link href={changeRequestHref(h.changeRequestId)} className="underline">
                {h.repositoryName} CR-{h.number}
              </Link>
            </Fragment>
          ))}
          {')'}
        </>
      )}
    </Banner>
  );
}
