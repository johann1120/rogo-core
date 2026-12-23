import type { CrViewMergeOrder } from '@rogo/api-schemas';
import Link from 'next/link';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { Disclosure } from '@/shared/components/ui/disclosure';

export function MergeOrderNote({ orders }: { readonly orders: readonly CrViewMergeOrder[] }) {
  if (orders.length === 0) return null;
  // One quiet line, folded: the order in short; the reasons and overlap behind it.
  const short = orders
    .map((order) => {
      if (order.firstChangeRequestId === null)
        return `${order.leftRef} / ${order.rightRef}: first to the final checks`;
      const leftFirst = order.firstChangeRequestId === order.leftChangeRequestId;
      return leftFirst
        ? `${order.leftRef} before ${order.rightRef}`
        : `${order.rightRef} before ${order.leftRef}`;
    })
    .join(' · ');
  return (
    <Disclosure
      aria-label="Merge order"
      className="text-xs text-muted-foreground"
      summary={`Merge order: ${short}`}
      summaryClassName="select-none truncate"
    >
      <div className="mt-1 flex flex-col gap-1 pl-3">
        {orders.map((order) => {
          const left = (
            <Link className="underline" href={changeRequestHref(order.leftChangeRequestId)}>
              {order.leftRef}
            </Link>
          );
          const right = (
            <Link className="underline" href={changeRequestHref(order.rightChangeRequestId)}>
              {order.rightRef}
            </Link>
          );
          const firstIsLeft = order.firstChangeRequestId === order.leftChangeRequestId;
          return (
            <p key={order.pairKey}>
              {order.firstChangeRequestId === null ? (
                <>
                  {left} and {right}: the first to reach the final checks merges first.
                </>
              ) : (
                <>
                  Merge {firstIsLeft ? left : right} before {firstIsLeft ? right : left}. Bring the
                  second branch up to date and rerun its checks.
                </>
              )}
              {order.basis === 'unrecorded_review'
                ? ' Review entry times were not recorded; the change request id breaks the tie.'
                : null}
              {order.basis === 'simultaneous_review'
                ? ' Review entry times were equal; the change request id breaks the tie.'
                : null}{' '}
              Overlap degree {order.degree}: {order.reason}
            </p>
          );
        })}
      </div>
    </Disclosure>
  );
}
