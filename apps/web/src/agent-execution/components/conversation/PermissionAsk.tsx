'use client';

// A permission the agent asked for, where it asked, while it can still be answered (02 U2: shared by
// every chat, moved here from the CR step's panel). Once decided, the thread's own row says what
// was decided.

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';

import type { PermissionItem } from '../agent-session/projection';

export function PermissionAsk({
  item,
  onDecide,
}: {
  readonly item: PermissionItem;
  readonly onDecide: (refId: string, decision: 'allow' | 'deny') => void;
}) {
  return (
    <Banner tone="warning" className="space-y-2 p-2" data-testid="permission-request">
      <div>
        Allow <span className="font-mono font-medium">{item.toolName}</span>?
      </div>
      <Disclosure summaryClassName="text-muted-foreground" summary="arguments">
        <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-1">
          {JSON.stringify(item.input, null, 2)}
        </pre>
      </Disclosure>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => {
            onDecide(item.refId, 'allow');
          }}
          data-testid="permission-allow"
        >
          Approve
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="border-destructive/40 text-destructive hover:bg-destructive/10"
          onClick={() => {
            onDecide(item.refId, 'deny');
          }}
          data-testid="permission-deny"
        >
          Deny
        </Button>
      </div>
    </Banner>
  );
}
