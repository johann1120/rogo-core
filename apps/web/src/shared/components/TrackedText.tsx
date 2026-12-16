export function changedText(before: string, after: string) {
  const left = before.split(/(\s+)/u),
    right = after.split(/(\s+)/u);
  let start = 0;
  // eslint-disable-next-line security/detect-object-injection -- both numeric cursors are bounded by their token arrays
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1;
  let end = 0;
  while (
    end < left.length - start &&
    end < right.length - start &&
    left[left.length - 1 - end] === right[right.length - 1 - end]
  )
    end += 1;
  return {
    prefix: left.slice(0, start).join(''),
    removed: left.slice(start, left.length - end).join(''),
    added: right.slice(start, right.length - end).join(''),
    suffix: end === 0 ? '' : left.slice(left.length - end).join(''),
  };
}
export function TrackedText({
  before,
  after,
}: {
  readonly before: string;
  readonly after: string;
}) {
  const change = changedText(before, after);
  return (
    <section aria-label="Changes" className="whitespace-pre-wrap break-words text-sm">
      {change.prefix}
      {change.removed === '' ? null : (
        <del title="Removed text" className="bg-destructive/10 text-destructive">
          {change.removed}
        </del>
      )}
      {change.added === '' ? null : (
        <ins title="Added text" className="bg-success/10 text-success no-underline">
          {change.added}
        </ins>
      )}
      {change.suffix}
    </section>
  );
}
