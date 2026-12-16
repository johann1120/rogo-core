// A dollar amount as the web shows it — the one USD formatter of the change request's pages (the
// step card's owner line, the overview, the redo preview): cents below $100, whole dollars from
// there. The amount is what the caller has; whether it is a floor ("at least") or not priced at
// all is the caller's wording around it.

export function formatUsd(usd: number): string {
  return usd >= 100 ? `$${usd.toFixed(0)}` : `$${usd.toFixed(2)}`;
}
