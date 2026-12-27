import type {
  Agent,
  EffectiveAssignmentRow,
  ExecutionProfileDto,
  HarnessCapabilitiesDto,
  Provider,
} from '@rogo/api-schemas';
import { budgetWords, fastUse, runLine } from '@/agent-execution/lib/agents';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { Pill } from '@/shared/components/ui/pill';
import { serverFetch } from '@/shared/lib/serverFetch';
import { AddAgent } from './AddAgent';
import { createAgentAction } from './actions';
import { DeleteAgentButton } from './DeleteAgentButton';
import { EffortCell } from './EffortCell';
import { fallbackLine } from './entries';
import { FastCell } from './FastCell';
import { TurnCapNote } from './TurnCapNote';

interface ListEnvelope<T> {
  data: T[];
  nextCursor: string | null;
}
interface DataEnvelope<T> {
  data: T;
}

// A line under the agent's model: the models it falls back to, in order
// (llm-provider-design D7), and its USD ceiling per run (D9). Nothing when unset.
// The turn cap beside them is `TurnCapNote`, linked to its setting.
function ModelNote({ line }: { readonly line: string | null }) {
  return line === null ? null : <div className="text-xs text-muted-foreground">{line}</div>;
}

// The roster: every agent, what it works as and what it runs on, how many
// activities point at it, whether it can run, and adding or removing one.
// Names are computed by the api from the attributes beside them — nothing
// here is typed by hand, and nothing here computes one.
export default async function AgentsPage() {
  const [agentsRes, profilesRes, harnessesRes, providersRes, effectiveRes] = await Promise.all([
    serverFetch<ListEnvelope<Agent>>('/api/agents?limit=100'),
    serverFetch<DataEnvelope<ExecutionProfileDto[]>>('/api/agents/execution-profiles'),
    // What each harness can express — the create form's effort options come
    // from here, not from the efforts the catalog presets happen to carry.
    serverFetch<DataEnvelope<HarnessCapabilitiesDto[]>>('/api/agents/harnesses'),
    // The model entries a routed harness runs, under their providers — the
    // create form's Model list for dsh (llm-provider-design D4).
    serverFetch<DataEnvelope<Provider[]>>('/api/providers'),
    serverFetch<DataEnvelope<EffectiveAssignmentRow[]>>(
      '/api/activity-assignments/effective?scopeLevel=global',
    ),
  ]);

  const usageCounts = new Map<string, number>();
  for (const row of effectiveRes.data) {
    const agentId = row.effective?.agentId;
    if (!agentId) continue;
    usageCounts.set(agentId, (usageCounts.get(agentId) ?? 0) + 1);
  }
  const agents = agentsRes.data.toSorted((a, b) => a.name.localeCompare(b.name));
  // Each model entry's levels, disabled ones included: an agent's effort picks
  // are its harness's ∩ its entry's (llm-provider-design D5).
  const levelsByEntry = new Map(
    providersRes.data.flatMap((provider) =>
      provider.entries.map((entry) => [entry.id, entry.levels] as const),
    ),
  );

  return (
    <AdminPage
      title="Agents"
      purpose="Who can work an activity, and what each one runs on."
      action={
        <AddAgent
          profiles={profilesRes.data}
          harnesses={harnessesRes.data}
          providers={providersRes.data}
          onCreate={createAgentAction}
        />
      }
    >
      <div className="flex flex-col gap-6">
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="py-2">Name</th>
              <th>Harness</th>
              <th>Model</th>
              <th>Effort</th>
              <th>Fast</th>
              <th>Used by</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {agents.map((agent) => {
              const cells = runLine(agent);
              const usedBy = usageCounts.get(agent.id) ?? 0;
              return (
                <tr key={agent.id} className="border-t border-border align-top">
                  <td className="py-2 pr-4">
                    <span className="inline-flex flex-wrap items-center gap-2 font-medium">
                      {agent.name}
                      {agent.disabledReason ? (
                        <Pill className="bg-warning/15 text-warning">disabled</Pill>
                      ) : null}
                    </span>
                    {agent.disabledReason ? (
                      <div className="text-xs text-muted-foreground">{agent.disabledReason}</div>
                    ) : null}
                  </td>
                  <td className="pr-4 tabular-nums text-muted-foreground">{cells.harness}</td>
                  <td className="pr-4 tabular-nums">
                    {cells.model}
                    <ModelNote line={fallbackLine(agent.fallbackEntryIds, providersRes.data)} />
                    <ModelNote line={budgetWords(agent.maxBudgetUsd)} />
                    <TurnCapNote maxTurns={agent.maxTurns} setting={agent.maxTurnsSetting} />
                  </td>
                  <td className="pr-4">
                    <EffortCell
                      agent={agent}
                      harnesses={harnessesRes.data}
                      levels={
                        agent.modelEntryId ? levelsByEntry.get(agent.modelEntryId) : undefined
                      }
                    />
                  </td>
                  <td className="pr-4">
                    <FastCell
                      agent={agent}
                      use={fastUse(
                        agent.harness,
                        agent.subscriptionFallbacks ?? [],
                        profilesRes.data,
                        harnessesRes.data,
                      )}
                    />
                  </td>
                  <td className="pr-4 tabular-nums">
                    {usedBy} {usedBy === 1 ? 'activity' : 'activities'}
                  </td>
                  <td>
                    <DeleteAgentButton id={agent.id} usedBy={usedBy} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </AdminPage>
  );
}
