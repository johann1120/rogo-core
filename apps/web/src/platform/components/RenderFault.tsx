'use client';

// A render that throws on a click: the dev-only seam behind `/dev/render-fault`,
// which the web smoke spec uses to prove an error boundary's report (run-logging
// 17.2). The click is one action: it reads the api once, then throws on the
// next render, so the read and the boundary's beacon carry the same
// correlation id.

import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';

function Thrown(): never {
  throw new Error('render fault (dev seam)');
}

export function RenderFault() {
  const api = useBrowserApi();
  const [thrown, setThrown] = useState(false);
  if (thrown) return <Thrown />;
  return (
    <Button
      type="button"
      variant="destructive"
      onClick={() => {
        // The answer does not matter; the request's correlation id does.
        void browserFetch(api, '/api/deployment?size=1').catch(() => {
          // the answer does not matter
        });
        setThrown(true);
      }}
    >
      Throw a render error
    </Button>
  );
}
