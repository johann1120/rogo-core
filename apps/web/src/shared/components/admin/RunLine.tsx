import type { Agent } from '@rogo/api-schemas';

import { runLine } from '@/agent-execution/lib/agents';

// The run's parts as CELLS — harness, session kind, model (the api's word for
// it), effort: in the order the agent's name puts them, so a row and the name
// in its picker say one thing. The caller supplies the enclosing `<tr>`.
//
// There was a fifth cell here, "works as" — "Rogo" / "A person" / "Nobody",
// computed from the agent's type and mode. It said the same thing as the
// session cell next to it in a second vocabulary, and collapsed three distinct
// modes into two words. The session kind is the platform's own term and is on
// screen already; the one thing the who-word carried alone — a step nobody
// runs — is the inert message, which says it in full.
export function RunLine({
  agent,
}: {
  readonly agent: Pick<
    Agent,
    'harness' | 'model' | 'modelLabel' | 'mode' | 'effort' | 'fast'
  > | null;
}) {
  const cells = runLine(agent);
  return (
    <>
      <td className="py-2 pr-4 tabular-nums text-muted-foreground">{cells.harness}</td>
      <td className="py-2 pr-4 tabular-nums text-muted-foreground">{cells.sessionKind}</td>
      <td className="py-2 pr-4 tabular-nums">{cells.model}</td>
      <td className="py-2 pr-4 tabular-nums text-muted-foreground">{cells.effort}</td>
    </>
  );
}
