import { readDoerDelivery } from '@rogo/api-schemas';

export function RecordedCheckWaivers({ output }: { readonly output: unknown }) {
  const waived = readDoerDelivery(output).checks.filter((check) => check.waiver !== undefined);
  if (waived.length === 0) return null;
  return (
    <section className="mt-3 rounded border p-3 text-sm" aria-label="Waived checks">
      <div className="font-medium">Waived checks</div>
      <ul className="mt-1 space-y-1">
        {waived.map((check) => (
          <li key={check.checkId}>
            {check.checkId} — waived by {check.waiver?.by}: {check.waiver?.reason}
          </li>
        ))}
      </ul>
    </section>
  );
}
