# Next actions — what can be done with anything that waits

**Status**: being built (`_plans/next-actions.md`) · **Updated**: November 10, 2026

One question — *what can be done with this now, and what does each choice cost* — has one answer
in Rogo, owned by one feature. A thing that waits (a change request's park, a ticket, an ask, an
intake, a work item, a Dispatcher finding, an agent approval) is a **subject**. The feature reads
the subject, decides what it allows, words each choice, says what each keeps or drops, and sends
the one the caller picked. Every surface — the CR page, the Dashboard, `explain_cr`, the MCP tools,
`unblock_cr`, the Dispatcher, Decide — shows and acts through it, so no two of them can answer
differently.

The case it answers (CR-21, prod, 2026-11-10): a final review parked as "not converging" allowing
`resume`, `override` and `redo`, and five places answered "what now" five ways — a park text
offering a Resume `resume_cr` refused, an override `problem.ts` called not overridable, an
`unblock_cr` that said "unknown", an `explain_cr` that led with a redo dropping 45 commits, and a
page listing conflicts a merge had resolved.

---

## The rules

1. **A subject's offers come only from its own current state.** Nothing else — no event history, no
   other subject's state, no hand-written sentence — adds, removes or reorders an offer. A park's
   reason states the problem and never names an action.
2. **Keep-first.** Offers are ordered so that every offer that keeps the work comes before any
   offer that drops some. The **primary** offer is the first one that keeps work.
3. **Nothing hidden.** Every offer says what it keeps and what it drops ("drops 45 commits"), and
   links the preview when one exists.
4. **Act on what was offered.** `act` carries the subject version the offer was made on; it refuses
   a kind not offered now, or a subject that moved since, and returns the current offers with the
   refusal.
5. **A refusal is a value.** `act` answers `done` or `refused { reason, offers }`; it never throws for
   a refusal.

## The parts

```
                   ┌──────────────── NextActionsService ────────────────┐
 subjectRef ──►    │ SubjectReader → OfferPolicy → ActionCatalog         │ ──► ActionOffer[]
                   │                 ConsequenceReader (keeps / drops)   │
 act(ref, a, by) ► │ SubjectReader → guards[] → ActionExecutor → Audit   │ ──► done | refused{reason, offers}
                   └─────────────────────────────────────────────────────┘
        ▲ registered per subject type (park, ticket, ask, intake, work_item, finding, approval)
```

| Part | Does | Where |
|---|---|---|
| `ActionOffer`, `ActRequest`, `ActResult` | The wire shapes | `packages/api-schemas/src/shared/next-actions.ts` |
| `SubjectReader<S>` | `read(id) → { state, version } \| null` | the domain's `features/next-actions/` |
| `OfferPolicy<S>` | `(state) → kinds[]`, pure, a subset of the subject's static `kinds` | the domain's `core/next-actions/` |
| `ActionCatalog` | Per kind: label (may depend on the subject's cause), meaning, mode, args schema, confirm | the domain's `core/next-actions/` |
| `ConsequenceReader<S>` | `(state, kind) → { keeps, drops, preview? }` | the domain's `core/next-actions/` |
| `ActionGuard` | One rule each: the version fence, offered-now, person-only callers | `shared/core/next-actions/guards.ts`, plus a subject's own |
| `ActionExecutor<S>` | Sends one kind through the same domain operation its route calls | the domain's `features/next-actions/` |
| `ActionAudit` | One `next_action.acted` / `next_action.refused` line with the `ActionAuditContext` | `shared/core/next-actions/` port, platform adapter |
| `NextActionsService` | `offers(ref)` and `act(request, by)` — wiring only | `apps/api/src/shared/core/next-actions/service.ts` |
| Registry | Built at boot from every subject's registration; refuses a kind with no catalog entry or no executor | `shared/core/next-actions/registry.ts`, registered in `infrastructure/wiring.ts` |
| `<OfferedActions>` | The one rendering of a list of offers | `apps/web/src/shared/components/ui/offered-actions.tsx` |
| `next_actions`, `act` | The agent's read and act | the owning interface's `features/agent-interface/` |

The core (`shared/core/next-actions/`) depends on its ports only; it never imports a domain
(`pnpm depcruise`). Each domain supplies its subjects; the composition root registers them.

### `ActionOffer`

```
{ subject: { type, id, version }, kind, mode: 'command' | 'navigate', label, meaning,
  consequence: { keeps, drops, preview? }, primary, args?, confirm?, href?, external? }
```

- `mode: 'navigate'` carries `href` (and `external: true` for an editor link); `act` is never called
  for it. A page or editor link is an offer like any other, so the Dashboard's link actions are
  offers.
- `args` names the kind's typed input; the web renders the form registered for that kind (the
  override reason, the round grant, the redo target).
- `version` is the subject's full fence. For a park it is a digest of today's captured identity
  (generation, lifecycle, position, park, paused), so `act` refuses everything today's routes refuse.

### Approval stays outside the core

A System's or a conversation's act still goes through the shared act-tool mechanism
(`platform/features/agent-interface/act-tool.ts`): the `act` MCP tool is an `actTool` whose policy
is a table keyed by `(subject.type, kind)`, deciding as each old tool did. Filing, `needs_approval`,
the fingerprint, execution ids and recovery are the mechanism's; once decided, its `act` calls
`NextActionsService.act`. The core only answers `done | refused`. A person-only kind (carry on,
approving an approval) is refused for a System caller by the core's caller guard, so a System can
never approve its own request through `act`.

## How a subject plugs in — the park

A change request's park is subject type `park`, id the change request's id.

1. **Reader** — the CR projection (`ICrStateReader`); the version is the captured-identity digest.
2. **Static kinds** — `resume`, `override`, `grant_rounds`, `carry_on`, `redo`, `stop_release`.
3. **Policy** (pure) — `park.allowedInputs` within those kinds, minus `override` and `resume` while
   the park's own base conflict is open. `preview_available` is a system input and never offered;
   `verdict` and `ask_answer` belong to the ticket and ask subjects.
4. **Catalog** — `resume` on a `not_converging` park is "Revise again"; elsewhere "Resume".
5. **Consequences** — `redo` from the redo preview (`whatARetryDrops`): "drops N commits"; every
   other kind keeps the branch.
6. **Executors** — behind one `ParkControl` port, each calling what the route calls:
   `sendControlSignal` (resume), `overrideReview`, `grantGateBudget`, the step-in service's carry-on
   (person-only), `redoFromStep`, `releaseChangeRequest`.
7. **Registration** — one entry in `infrastructure/wiring.ts`; the contract spec
   (`apps/api/test/port-contracts/next-actions/`) runs against it like every other subject.

CR-21's park then offers: **Revise again** (primary, keeps the branch), **Override**, **Redo**
(drops 45 commits).

**What Resume does on a parked gate.** The gate re-enters the round it parked in and asks its
checks again: every validator that is not a reviewer (`local_verification` and the other checks),
whether it approved or rejected before the park. A check that now passes lets the round go on to
its reviewers; one that fails again parks again, and the next Resume asks it again. The merge
gate's validators are checks alone, so there Resume runs the checks again and nothing else.
`local_verification` reuses a passed run on an unchanged tree, so a tree changed during the park
is checked before it is reviewed. A reviewer's decision stands: one that rejected, on its own
finding or on a completion reason, stays decided, and the way past it is a Redo. The forgetting
happens when the gate is re-entered after a park (`runGateCycle`, `shared-steps.ts`, behind the
workflow marker `gate-resume-reruns-rejected`), never on a continue-as-new, so a park saved before
the marker needs one Resume like any other and a history resumed before it replays as it ran.

## Adding one

- A **subject**: a reader, a pure policy, its consequences and its executors, registered once.
- An **action kind**: a catalog entry and an executor.
- A **rule**: a guard.

`NextActionsService`, `<OfferedActions>`, `next_actions` and `act` never change for any of them.
The lint rule `rogo/next-actions-through-the-feature` flags code elsewhere that builds an action
list or a next-action sentence from a subject's state.

## Stop provenance and explanation

A selected stop has one writer: the CR store's `stopSet` change, stored with the stop in
`CrView.control.stop.source`. Repository admission captures the repository id, policy setting
and selection time; an explicit manual start captures its actor and time. Old documents and
starts without that field read as `unknown`. Current repository settings never establish past
provenance. `stopReached` updates arrival/leave facts without changing the selected source;
recovery retains the stored source and sends it in its typed workflow input.

The workflow's `stop-point-provenance-v1` patch records that frozen source on the stop park and
uses it for the park cause. Histories before the patch keep their prior command shape. The
workflow never reads the live Dispatcher switch.

`change-requests/core/next-actions/stop-point.ts` owns the pure stop explanation. It combines
saved provenance/arrival with live automation state, pause, pending release and the existing
admission facts. Unknown or pending admission stays explicit: turning the Dispatcher on does
not promise release. The park reader, pipeline/snapshot readers and Dispatcher findings use this
one policy; agent text, the CR banner and Delivery render its typed result. Reads of unavailable
Dispatcher state say `unknown`, independently of its default `off` setting.

The explanation grants no action. Park offers still come from `parkPolicy`; Dispatcher findings
still use their existing proposal policy; admission checks and claims remain with StartAdmission.
The existing next-actions version fence rejects moved parks, and release rechecks admission at
execution, including when automation changes after the person read the page.
