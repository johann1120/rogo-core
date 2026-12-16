'use client';

import type { Agent, AssignmentLevel, EffectiveAssignment, ScopeLevel } from '@rogo/api-schemas';
import { useRef, useState } from 'react';

import { AgentSelect } from '@/shared/components/admin/AgentSelect';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';

import { clearAssignmentAction, setAssignmentAction } from './actions';

// A panel's size (_plans/review-panels.md, Decisions): the API refuses
// anything else (`panelRefusal`); the editor never offers it.
const PANEL_MIN_MEMBERS = 2;
const PANEL_MAX_MEMBERS = 4;

type Shape = 'single' | 'panel';

// One member slot. The key is the slot's own, never its position: removing
// member 2 of 3 must not hand member 3's picker to member 2's row.
interface Seat {
  readonly key: number;
  readonly agentId: string;
}

// Opens under the row (Design plan): who, Save, Clear this override (only
// when the winning row is set at THIS scope), Cancel. Scope is the page's —
// never a per-row control.
//
// One picker (admin-ui-execution-and-defaults Phase 10) — no separate "on
// what" profile override. Overriding a step now means picking a DIFFERENT
// agent, never swapping the profile under the same one: every `Agent`
// already carries its harness/model/mode fixed as its own columns, so a
// step changes them by changing WHICH agent it names.
//
// On a panel-capable activity (_plans/review-panels.md, 6.1) "who" is one
// agent or a panel: 2 to 4 members, in order, and a consolidator that merges
// their outputs. The panel lives on the same assignment row — the members on
// it, the consolidator as its agent — so a single-agent save sends no members,
// which is also how a panel is taken off a row.
//
// The second picker is the assurance level: an assignment is identified by
// its level as well as its scope, so saving at `L3` writes the row that only
// applies to an escalated change and leaves the every-level row alone. Moving
// it is a real move — the old row is cleared and the new one written, because
// leaving both behind would silently keep the old level in force.
//
// The API refuses what it cannot honour — the panel rules, and the L3 family
// rule on a single reviewer and a panel alike — in a sentence; the editor
// shows it under the form and stays open.
export function StepEditor({
  activityType,
  panelCapable,
  scope,
  scopeId,
  agents,
  effective,
  level,
  onClose,
}: {
  readonly activityType: string;
  // Whether the activity can run as a panel (`activitySchema.panelCapable`).
  readonly panelCapable: boolean;
  readonly scope: ScopeLevel;
  readonly scopeId: string | null;
  readonly agents: readonly Agent[];
  readonly effective: EffectiveAssignment | null;
  // The level the LINE states — what the level picker opens on.
  readonly level: AssignmentLevel | null;
  readonly onClose: () => void;
}) {
  const initialMembers = effective?.panelMemberIds ?? [];
  const isPanel = initialMembers.length >= PANEL_MIN_MEMBERS;
  const [shape, setShape] = useState<Shape>(panelCapable && isPanel ? 'panel' : 'single');
  const [agentId, setAgentId] = useState(effective?.agentId ?? '');
  const [members, setMembers] = useState<readonly Seat[]>(() =>
    (isPanel ? initialMembers : Array.from({ length: PANEL_MIN_MEMBERS }, () => '')).map(
      (id, index) => ({ key: index, agentId: id }),
    ),
  );
  const nextKey = useRef(Math.max(initialMembers.length, PANEL_MIN_MEMBERS));
  const [consolidatorId, setConsolidatorId] = useState(isPanel ? (effective?.agentId ?? '') : '');
  const [appliesTo, setAppliesTo] = useState<AssignmentLevel | null>(level);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canClear = effective !== null && effective.from === scope;
  const moved = appliesTo !== level;
  const panel = panelCapable && shape === 'panel';
  // Headless only for now (review-panels Decisions, R2): a person or a
  // session-mode agent is refused a seat, so it is not offered one. An agent
  // already seated stays listed, so the picker shows the row as it is.
  const seated = new Set(isPanel ? [...initialMembers, effective?.agentId] : []);
  const seatAgents = agents.filter((a) => canSit(a) || seated.has(a.id));

  function addMember(): void {
    const key = nextKey.current;
    nextKey.current += 1;
    setMembers((current) =>
      current.length >= PANEL_MAX_MEMBERS ? current : [...current, { key, agentId: '' }],
    );
  }

  function removeMember(key: number): void {
    setMembers((current) =>
      current.length <= PANEL_MIN_MEMBERS ? current : current.filter((seat) => seat.key !== key),
    );
  }

  function pickMember(key: number, id: string): void {
    setMembers((current) =>
      current.map((seat) => (seat.key === key ? { key, agentId: id } : seat)),
    );
  }

  async function handleSave(): Promise<void> {
    if (panel && (consolidatorId === '' || members.some((seat) => seat.agentId === ''))) {
      setError('Pick an agent for every member and for the consolidator.');
      return;
    }
    const single = agentId === '' ? null : agentId;
    setSaving(true);
    setError(null);
    try {
      const result = await setAssignmentAction({
        activityType,
        agentId: panel ? consolidatorId : single,
        scopeLevel: scope,
        scopeId,
        assuranceLevel: appliesTo,
        panelMemberIds: panel ? members.map((seat) => seat.agentId) : [],
      });
      if (result.error !== null) {
        setError(result.error);
        return;
      }
      // Moving a row to another level means the row it came from is gone —
      // otherwise both stay in force and the old level keeps the old agent,
      // which is the opposite of what "Applies to: L3" just said. Only ever
      // the row set at THIS scope: an inherited one is not ours to delete.
      if (moved && canClear) await clearAssignmentAction(effective.id);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleClear(): Promise<void> {
    if (!effective) return;
    setSaving(true);
    try {
      await clearAssignmentAction(effective.id);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border bg-card p-4">
      {panelCapable && (
        <Field>
          <Label htmlFor={`shape-${activityType}`}>Single agent or panel</Label>
          <Select
            id={`shape-${activityType}`}
            value={shape}
            onChange={(event) => {
              setShape(event.target.value === 'panel' ? 'panel' : 'single');
            }}
          >
            <option value="single">Single agent</option>
            <option value="panel">Panel</option>
          </Select>
          <FieldHint>
            {panel
              ? `${String(PANEL_MIN_MEMBERS)} to ${String(PANEL_MAX_MEMBERS)} agents each work the step on their own; the consolidator merges their outputs into the step's one output. Every seat runs headless.`
              : 'One agent works the step.'}
          </FieldHint>
        </Field>
      )}
      {panel ? (
        <>
          {members.map((seat, index) => {
            const position = String(index + 1);
            return (
              <Field key={seat.key}>
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor={`member-${activityType}-${String(seat.key)}`}>
                    Member {position}
                  </Label>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-auto p-0 text-xs"
                    aria-label={`Remove member ${position}`}
                    disabled={saving || members.length <= PANEL_MIN_MEMBERS}
                    onClick={() => {
                      removeMember(seat.key);
                    }}
                  >
                    Remove
                  </Button>
                </div>
                <AgentSelect
                  id={`member-${activityType}-${String(seat.key)}`}
                  agents={seatAgents}
                  value={seat.agentId}
                  onChange={(id) => {
                    pickMember(seat.key, id);
                  }}
                  emptyOption={{ value: '', label: 'Pick an agent' }}
                />
              </Field>
            );
          })}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || members.length >= PANEL_MAX_MEMBERS}
              onClick={addMember}
            >
              Add a member
            </Button>
          </div>
          <Field>
            <Label htmlFor={`consolidator-${activityType}`}>Consolidator</Label>
            <AgentSelect
              id={`consolidator-${activityType}`}
              agents={seatAgents}
              value={consolidatorId}
              onChange={setConsolidatorId}
              emptyOption={{ value: '', label: 'Pick an agent' }}
            />
          </Field>
        </>
      ) : (
        <Field>
          <Label htmlFor={`who-${activityType}`}>Who works it</Label>
          <AgentSelect
            id={`who-${activityType}`}
            agents={agents}
            value={agentId}
            onChange={setAgentId}
            emptyOption={{ value: '', label: 'Skip — no agent' }}
          />
        </Field>
      )}
      <Field>
        <Label htmlFor={`level-${activityType}`}>Assurance level</Label>
        <Select
          id={`level-${activityType}`}
          value={appliesTo === null ? '' : String(appliesTo)}
          onChange={(event) => {
            setAppliesTo(parseAppliesTo(event.target.value));
          }}
        >
          <option value="">Every level</option>
          <option value="1">L1 — the reviewer need not be independent</option>
          <option value="2">L2 — a different agent must review</option>
          <option value="3">L3 — a different model lineage must review</option>
        </Select>
        <FieldHint>
          The design triage resolves a level for every change request. A row set at one level runs
          instead of the every-level row when the triage lands on it.
        </FieldHint>
      </Field>
      {error !== null && (
        <FieldHint tone="error" role="alert">
          {error}
        </FieldHint>
      )}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          size="sm"
          disabled={saving}
          onClick={() => {
            void handleSave();
          }}
        >
          Save changes
        </Button>
        {canClear && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => {
              void handleClear();
            }}
          >
            Clear this override
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// Whether an agent may sit on a panel today (review-panels Decisions, R2;
// the API's `seatRefusal`): not a person, and not a session — a model that
// runs headless, a system agent and the canned Null agent may.
function canSit(agent: Agent): boolean {
  if (agent.type === 'human') return false;
  return agent.mode !== 'auto_session' && agent.mode !== 'user_session';
}

// The level off the `<select>`'s string value. '' is the every-level row, and
// anything the schema does not know reads as that too rather than throwing on
// a value the operator cannot have typed.
function parseAppliesTo(value: string): AssignmentLevel | null {
  if (value === '1') return 1;
  if (value === '2') return 2;
  if (value === '3') return 3;
  return null;
}
