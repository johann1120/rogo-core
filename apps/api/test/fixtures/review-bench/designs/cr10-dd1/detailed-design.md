# Detailed design — CR-10 Collapse 'Watching the run' on the step card and open it in a full-size overlay

## Summary

- The step card's inline RunThread becomes a collapsed WatchHost row. The row opens a read-only WatchView either in a Dialog with a new fill body or in a window of its own, and every base Conversation offers the same Watch actions.
- Today's Conversation body moves into a new ConversationBase.tsx. The split breaks the Conversation → WatchHost → WatchView import loop, and ConversationBase gains a non-shrinking headerEnd slot beside the replaceable status line.
- WatchView sets ConversationBase's internal passive mode. Thread then uses its own passive question, permission and approval rows, and no QuestionSet, PermissionAsk, ApprovalCard, Retry or composer mounts.
- popout.ts gains useWatchWindow. It opens a window named rogo-watch-<id> at /conversations/<id>?watch=1 without reloading a window that is already open, and uses no BroadcastChannel. The conversation page renders WatchView before any purpose's pop-out.
- StepInPanel keys the host by record and conversation and ignores an offer fetched for a previous record. RunThread.tsx, its spec and runThreadSource are removed.
- The change is web only. Component specs prove it, and the change request page smoke spec watch-the-run.spec.ts proves it in the browser.

## Narrative

### Consolidation

The two members agreed on the shape. Where they differed, this detail takes one way:
- **Extracting the base view.** m1 named the extracted file ConversationBase.tsx and m2 named it ConversationContent.tsx. This detail keeps one file, ConversationBase.tsx. It also adopts m2's internal `passive` row mode. The code shows why: `readOnly` alone still mounts a disabled `QuestionSet` and a locked `ApprovalCard` (`Conversation.tsx` `baseRow`), and D4 says no answer or approval control renders. Thread already has passive `QuestionsRow`, `PermissionRow` and `ApprovalRow` (`Thread.tsx` `Row`).
- **RunThread.** m1 removes it and m2 keeps it as an adapter. This detail removes it: StepInPanel places WatchHost directly, so the extra layer is not kept.
- **The watch window.** m1 had a WatchWindow client component and spec, and m2 put the branch in page.tsx with a page.spec.tsx. This detail renders WatchView from page.tsx and proves the dispatch with page.spec.tsx. The repository already tests a server page this way (`app/(agent-execution)/sessions/[ticketId]/page.spec.tsx`).
- **Opener.** This detail adopts m2's opener, which does not reload an open watch window. Calling `window.open(path, name)` on an existing named window navigates it again, and D3 wants a second click to focus it.
- **Stale offers.** This detail adopts m2's stale-offer guard in StepInPanel. Today `conversationId` falls back to `offer?.conversationId`, which can be the previous record's while the new offer loads.
- **Names.** Taken from m1: `?watch=1`, `rogo-watch-<id>`, `body?: 'scroll' | 'fill'`, `watchPopOutPath` and the smoke spec name `watch-the-run.spec.ts`.

### Base view and actions (P2, P3)

`ConversationBase.tsx` holds today's `Conversation` body unchanged, plus two internal props:
- **`headerEnd`.** The status line (the base `StatusLine` or the purpose's `statusLine`) sits in a `min-w-0 flex-1` cell. `headerEnd` sits beside it in a `shrink-0` cell, so a custom status line cannot hide it (D1, QD2). The existing `actions` prop stays inside the base StatusLine.
- **`passive`.** `rowOf` returns undefined for every item, so Thread renders its own passive rows. Answers are not folded (`withoutFoldedAnswers` is skipped), so canonical answer rows show. The footer is null.

`Conversation.tsx` keeps its name and `ConversationProps`. It renders `ConversationBase` with `headerEnd={<WatchHost variant="actions" conversationId={conversation.id} sessionKey={conversation.sessionKey} roleName title={`Watching: ${roleName}`}/>}`. The actions are disabled while `conversation.id` is null. None of the eight consumers changes.

`WatchView.tsx` calls `useConversation({ id, sessionKey, roleName })` and renders `ConversationBase` with `readOnly`, `passive`, `verbose`, `className="h-full min-h-0"` and the run's empty message. It takes only identity and display props. It renders ConversationBase directly, never the Conversation wrapper, so it never offers Watch on itself.

### Watch host (P1)

`WatchHost.tsx` has two variants:
- **`row`:** the label 'Watching the run' with 'Watch the run' and 'New window' Buttons, at a fixed height.
- **`actions`:** compact ghost 'Watch' and 'New window' Buttons.

The host owns `<Dialog size="full" body="fill" title>`. It mounts WatchView only while the dialog is open, because Dialog keeps its children mounted while closed (D5).

'New window' calls `useWatchWindow(id).open(roleName)` synchronously in the click handler. When the browser blocks it, a line appears: 'Your browser blocked the new window — watch it here instead.', with a 'Watch here' Button that opens the overlay.

Focus:
- Esc and × close through Dialog's single close path, which returns focus to the trigger.
- If the host unmounts while open (a key change or a park), its effect cleanup calls `fallbackFocus`, because no `close` event fires on an element that has been removed.

### Dialog fill body (P7)

Dialog gains `body?: 'scroll' | 'fill'`:
- `'scroll'` is the default and keeps `max-h-[calc(90vh-2.75rem)] overflow-auto p-4`.
- `'fill'` renders `flex h-[calc(90vh-2.75rem)] min-h-0 flex-col overflow-hidden` with no padding.

The flex classes go on the body div, not on the `<dialog>` element, so a closed dialog stays hidden.

The height chain is: fill body → WatchView (`h-full min-h-0`) → ConversationBase (`flex h-full min-h-0 flex-col`) → Thread. Only the Thread scrolls, and its existing bottom-following and 'N new' jump provide R3 (D6).

### Window (P4, P5)

**Opener (`popout.ts`).**
- `watchPopOutPath(id, role?)` builds `/conversations/<id>?watch=1&role=…`.
- `useWatchWindow(id)` returns `{ open, blocked }` and keeps a ref to the handle it opened.
- **Live handle:** `open` focuses it without navigating.
- **No live handle:** `open` calls `globalThis.open('', 'rogo-watch-<id>', featuresFor(readPlacement()))`. A new blank window is sent to the watch path. A window that is already on the watch route is only focused. Reading the window's location is guarded with try/catch for the time it spends on an auth redirect.
- **Blocked:** a null result, or a thrown error, sets `blocked`.
- On success it records `writePlacement` on `pagehide`.
- The name differs from the chat pop-out's `rogo-conversation-<id>`. No BroadcastChannel is constructed, and `usePopOut` and `usePopOutWindow` are unchanged.

**Route (`page.tsx`).** The page reads `searchParams`. With `watch` present, it renders `<BrowserApiProvider>` containing a full-height (`h-dvh`) heading 'Watching: <role>' and `<WatchView id sessionKey={conversation.sessionKey}>`. This happens straight after the existing authenticated `pageRead`, before the `cr_step` ticket lookup and before `popOutOf`.
- `role` is display text only, clamped to 80 characters, with 'the conversation' as the fallback.
- A failed read renders only `LoadError`.
- Without `watch`, the route is unchanged (RK-default-popout-writable, accepted).

### Step card (P6)

When the chat is not open, StepInPanel renders this where RunThread was: `<WatchHost key={`${record.id}:${conversationId}`} variant="row" conversationId sessionKey={runThreadKey(conversationId)} roleName title={`Watching the run: ${roleName}`} fallbackFocus={focusPanel}/>`.
- A key change unmounts the host, and so closes its overlay. So does `chatOpen` swapping in StepChat (D5).
- The offer and the step-in list are stored with the `record.id` they were fetched for. A result for another record is treated as not yet loaded, so a new record never briefly opens the previous record's conversation.
- `focusPanel` focuses an enabled StepInBar control when there is one, and otherwise the panel `section` (`tabIndex={-1}`, `aria-label="Step in"`).
- StepInBar, StepChat and RunCopyPanel stay outside the host.
- RunThread.tsx and its spec are removed. `runThreadSource` leaves runThreadClient.ts because nothing else uses it; `runThreadKey` stays for StepChat and the row.

### Lifecycle

- **Collapsed:** subscribes to nothing.
- **Overlay:** follows only while mounted.
- **Window:** owns its follower and stays pinned to its URL's id after the run ends or parks.
- **Catch-up:** on open, reconnect and gaps, catch-up is `useConversation`'s own `since` read.
- **Coexistence:** the overlay and the window can be open at the same time. A chat's 'Bring back' cannot reach the watch window.
- **Late results:** a late result for a superseded identity lands in a host that has already unmounted.

### Coverage

Component specs:
- **WatchHost.spec:** the row shows no thread rows and joins no room while closed; Watch opens a dialog with the title; Esc returns focus to the trigger; unmounting while open calls the fallback; a blocked window shows 'Watch here'.
- **WatchView.spec:** ports RunThread.spec (logged steps, the `step:<id>` room, live appends). Proves no textbox, answer, permission, approval or proposal control, and no mutation call, while access is pending, failed or `write: true`. Proves no Watch action inside the view.
- **Conversation.spec:** Watch and New window appear under the default status line and under a custom `statusLine`, and are disabled with no id; the existing interactive tests stay green.
- **page.spec:** watch mode renders WatchView for headless_run, cr_step, target_chat and a generic purpose, without the ticket lookup.
- **popout.spec:** the watch name and path; focusing without navigating; reopening a closed window; reporting a block; no BroadcastChannel.
- **dialog.spec:** the fill body versus the default body.
- **StepInPanel.spec:** the collapsed row; the overlay closes on a record change, on a park into StepChat and on a stale offer; focus falls back; StepInBar and copies stay on the card.

Smoke spec: `watch-the-run.spec.ts` stages the worker's subscription stub as person-ask.spec.ts does. Against a long scripted headless run it proves:
- the collapsed row, whose height stays fixed;
- the dialog opens;
- the dialog body's scrollHeight equals its clientHeight while the thread scrolls;
- bottom-following and the 'N new' jump;
- Esc returns focus;
- the New window page has no textbox and the StepInBar is still on the card.

No scripts, seed data or proof documents are added (dm-4).

### Scope of the api rules

Every file this change touches is under apps/web (see the files list); no file under apps/api changes.
No api route or middleware changes, and no code reads who is calling, so `actorOf(req)` and `platform/features/middleware/actor.ts` are untouched.
Nothing reads or derives a draft's readiness, chain or overlap hold, so `readinessOf` in `work-tracking/core/work-items/readiness.ts` and `dispatch/core/overlap/hold.ts` are untouched.
No file under apps/api/src changes, so no log line is written through any logger and no audit fact is emitted.

### Functional areas

- **`conversations` (primary).** Reason: the watch host, the read-only watch view, the base view's Watch actions and the route's watch mode are the conversation capability this change is about. Files: ConversationBase, Conversation, WatchHost, WatchView and their specs in `apps/web/src/agent-execution/components/conversation/`, and the route `page.tsx` with its new `page.spec.tsx` in `apps/web/app/(agent-execution)/conversations/[id]/`.
- **`cr-page` (primary).** Reason: the step card on the change request page is where the run collapses to one row, and the page's smoke spec proves it. Files: StepInPanel and its new spec, the removed RunThread files and runThreadClient.ts (claimed by the change-requests policy's components/ and lib/ entries), and the smoke spec under `apps/web/test/e2e/change-requests/`.
- **`sessions` (touched).** Reason: the watch window needs its own opener, and the pop-out opener lives in the sessions area, so the change reaches it as a caller without being about sessions. Files: `popout.ts` gains `useWatchWindow` and `watchPopOutPath`, and its spec in `components/agent-session/` gains the watch cases.
- **`primitives` (touched).** Reason: the overlay needs a body of definite height so only the transcript scrolls (D6), and Dialog is the shared primitive that owns the body, so the change reaches it through an opt-in prop. Files: `dialog.tsx` gains `body='fill'`, and its spec in `shared/components/ui/` gains the fill cases.
- **`live-view` (touched, unused).** Reason: kept from intake's list because the live view's detail panel hosts the step card; that panel is unchanged.

Every file and spec this change touches lands in one of the five entries above, each with its role and its reason.
The eight Conversation consumers change no file, and no type in packages/api-schemas or in a shared web lib changes.
No entry is new or amended, so none renames an existing area and none needs a parent or a folder.
No rigor or sensitivity floor is set, raised or lowered.
Nothing is unmapped; live-view carries its unusedReason.

### Side effects

Every file this change touches is under apps/web. No server path in the side-effects checklist's scope changes, and nothing writes a row, file, branch, event or message. The only browser-side write is the existing localStorage placement preference, which `writePlacement` already keeps.

### Observability

1. **Log lines:** none added or changed. No api or worker code moves, so nothing is written through getLogger(); getAuditLogger() and the base pino instance are not called either.
2. **Key moments:** the only server-side work is the existing `GET /api/conversations/:id` read (start: the window opens) and the existing `GET /api/conversations/:id/events` reads (outcome: the transcript loads; failure: a 4xx or 5xx). Their existing per-request log lines and spans, carrying the browser-minted correlation id, are what `pnpm logs corr <id>` shows. Opening, closing and focusing the overlay or window happen only in the browser and reach no server, so there is no server moment to mark. This change adds no logSessionEvent name and no wide-event field.
3. **Spans:** the reads run under the existing HTTP request spans of `GET /api/conversations/:id` and `/events`. No new span or child span is opened. The change sets no span attributes and calls no helper from `apps/api/src/platform/infrastructure/otel`. OTLP/HTTP export to Tempo is unchanged.
4. **Metrics:** none added, and no scrape job. There are fewer events-route requests than today, because the collapsed row no longer subscribes; Tempo's RED metrics already count those requests.
5. **Audit facts:** none. getAuditEmitter() is not called, and @rogo/audit-events, its fixtures, its version and the run audit checks are untouched.
6. **Dashboards and alerts:** an operator only needs to see whether the conversation read and events routes the watch view calls are failing or slow, and nothing should wake them. Watching is read-only, so a broken view stops no change request, step or run. The existing RED panels for the api service in Grafana (rate, errors and duration per route, from Tempo's metrics generator) already show those two routes. Browser errors in the view reach the existing browser error reporting. No new panel, alert, datasource or database reader (grafana_rogo_ro) is needed, and docker/grafana/provisioning/ is untouched.
7. **Legibility of failure:** presentation only. The signal is apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts in pnpm e2e:smoke, which fails naming the collapse, scroll, focus or read-only regression.
8. **Cost:** no Loki or Alloy label is added, and changeRequestId stays off the labels. No line or span is added. Loki and Tempo retention (30 days on prod, 72 h on local, develop and e2e) and the run record are unchanged.

The `role` query value is display text only and grants nothing.
No secret, token or personal data enters any signal.
No port is added or changed, and debugging stays on pnpm logs.
No Docker object, image, script or compose file is created; verification runs through pnpm check and pnpm e2e:smoke on the existing e2e stacks.

## Files

### `conversations`

- `apps/web/src/agent-execution/components/conversation/Conversation.tsx` (existing) — P3 Base conversation watch actions
  - Conversation becomes a thin wrapper over ConversationBase that puts a WatchHost (variant 'actions') in its headerEnd slot, so every consumer offers Watch and New window without an edit.
  - The body (StatusLine, baseRow, composer, read-only handling) moves unchanged to ConversationBase.tsx.
  - ConversationProps stays exported from here, so no consumer's imports change.
  - The actions are disabled while conversation.id is null; the inline thread, slots, drafts and the existing actions prop stay as they are.
  - satisfies: D1, D2
  - `apps/web/src/agent-execution/components/conversation/Conversation.tsx:40` `ConversationProps` — The public props every consumer passes; they stay exported from this file.
  - `apps/web/src/agent-execution/components/conversation/Conversation.tsx:89` `StatusLine` — Renders the live dot, label and the actions prop; it is replaced whole when a purpose passes statusLine, which is why the watch actions go outside it.
  - `apps/web/src/agent-execution/components/conversation/Conversation.tsx:184` `baseRow` — Mounts QuestionSet, PermissionAsk, ApprovalCard and Retry for items; it moves to ConversationBase and is skipped in passive mode.
- `apps/web/src/agent-execution/components/conversation/ConversationBase.tsx` (new) — P3 Base conversation watch actions, P2 Read-only watch view
  - Holds today's Conversation body unchanged, plus two internal props: headerEnd and passive.
  - headerEnd renders in a shrink-0 cell beside a min-w-0 flex-1 cell holding the base StatusLine or the purpose's statusLine, so a custom status line cannot hide it.
  - passive makes rowOf return undefined for every item, so Thread renders its own passive question, permission and approval rows.
  - passive also skips withoutFoldedAnswers, so canonical answer rows show, and renders no footer.
  - WatchView renders this file directly, so a watch view never offers Watch on itself and there is no import loop.
  - satisfies: D1, D4
- `apps/web/src/agent-execution/components/conversation/Conversation.spec.tsx` (existing) — P3 Base conversation watch actions
  - Adds tests that Watch and New window render beside the default status line and beside a custom statusLine.
  - Adds tests that the actions are disabled with no conversation id.
  - The existing composer, draft, answer, permission and slot tests stay green against the wrapper.
  - satisfies: D1, D2, D7
  - `apps/web/src/agent-execution/components/conversation/Conversation.spec.tsx` — The base view's existing component spec, which gains the watch-action cases.
- `apps/web/src/agent-execution/components/conversation/WatchHost.tsx` (new) — P1 Watch host
  - The shared watch host, in two variants: 'row' (a label with 'Watch the run' and 'New window', at a fixed height) and 'actions' (compact ghost 'Watch' and 'New window').
  - Owns Dialog size='full' body='fill' with the given title, and mounts WatchView only while open.
  - New window calls useWatchWindow(id).open(role) synchronously from the click.
  - A blocked window shows a one-line note with a 'Watch here' Button that opens the overlay.
  - If the host unmounts while open, its effect cleanup calls fallbackFocus; otherwise focus returns through Dialog's openerRef.
  - satisfies: R1, R2, D1, D3, D5
- `apps/web/src/agent-execution/components/conversation/WatchHost.spec.tsx` (new) — P1 Watch host
  - Proves the row shows no thread rows and joins no session room while closed, and that closing releases the room.
  - Proves Watch opens a dialog with the title, and that Esc and × return focus to the trigger.
  - Proves unmounting while open calls fallbackFocus, and that a blocked window offers 'Watch here'.
  - satisfies: R1, R2, D3, D5
- `apps/web/src/agent-execution/components/conversation/WatchView.tsx` (new) — P2 Read-only watch view
  - The read-only watch view: useConversation({id, sessionKey, roleName}) rendered through ConversationBase with readOnly, passive, verbose and h-full min-h-0.
  - Accepts only identity and display props, so no row override, filter, slot, composer, draft or action can enter it.
  - Its subscription lives only while it is mounted; the status line shows Live, reconnecting and ended.
  - satisfies: R3, R4, D4
- `apps/web/src/agent-execution/components/conversation/WatchView.spec.tsx` (new) — P2 Read-only watch view
  - Ports RunThread.spec: logged tool and text rows show, the view joins the step:<id> room, and live events append.
  - With question, permission, approval and proposal rows, and access pending, failed or write:true, proves there is no input or write control and no mutation call.
  - Proves there is no Watch action inside the view, and that unmounting releases the follower.
  - satisfies: R3, R4, D4, D1
- `apps/web/app/(agent-execution)/conversations/[id]/page.tsx` (existing) — P4 Conversation window watch mode
  - With ?watch present, renders WatchView full height under a 'Watching: <role>' heading inside BrowserApiProvider, right after the authenticated pageRead and before the cr_step lookup and popOutOf.
  - The role query value is display text only: clamped to 80 characters, with 'the conversation' as the fallback.
  - A failed read still renders only LoadError; the route without watch is unchanged.
  - satisfies: D3, D4
  - `apps/web/app/(agent-execution)/conversations/[id]/page.tsx:41` `ConversationPopOutPage` — The server page that reads the conversation and dispatches by purpose; it gains the searchParams watch branch.
  - `apps/web/app/(agent-execution)/conversations/[id]/page.tsx:80` `popOutOf` — Picks target chat's or the base writable pop-out; watch mode returns before it.
  - `apps/web/app/(agent-execution)/conversations/[id]/page.tsx:48` `LoadError` — Rendered when the conversation read fails; kept for watch mode.
- `apps/web/app/(agent-execution)/conversations/[id]/page.spec.tsx` (new) — P4 Conversation window watch mode
  - Proves watch mode renders only WatchView for headless_run, cr_step, target_chat and a generic purpose, and never requests the cr_step ticket context.
  - Proves a failed read renders LoadError, that the role falls back, and that the dispatch without watch is unchanged.
  - satisfies: D3, D4

### `sessions`

- `apps/web/src/agent-execution/components/agent-session/popout.ts` (existing) — P5 Watch window opener
  - Adds watchPopOutPath(id, role?), which builds /conversations/<id>?watch=1&role=….
  - Adds useWatchWindow(id) returning {open, blocked}, under the window name rogo-watch-<id>, distinct from the chat's rogo-conversation-<id>.
  - open focuses a live handle without navigating. Otherwise it acquires the named window with an empty URL and navigates it only when blank; location reads are guarded.
  - Reuses readPlacement, featuresFor and writePlacement. A null or throwing open sets blocked.
  - Never constructs a BroadcastChannel; usePopOut and usePopOutWindow are unchanged.
  - satisfies: D3
  - `apps/web/src/agent-execution/components/agent-session/popout.ts:117` `usePopOut` — The chat opener: it names the window rogo-conversation-<id> and couples opening with channel hints. It stays unchanged.
  - `apps/web/src/agent-execution/components/agent-session/popout.ts:40` `readPlacement` — Reads the remembered window geometry from localStorage with a sanitised fallback; the watch opener reuses it.
  - `apps/web/src/agent-execution/components/agent-session/popout.ts:66` `writePlacement` — Stores the child's geometry on pagehide; the watch opener reuses it.
  - `apps/web/src/agent-execution/components/agent-session/popout.ts` `useWatchWindow` (proposed) — The new watch-only opener.
- `apps/web/src/agent-execution/components/agent-session/popout.spec.ts` (existing) — P5 Watch window opener
  - Adds tests that the watch path and name differ from the chat's, that a second click focuses without navigating, and that a closed window reopens.
  - Adds tests that a blocked or throwing open reports blocked, that no BroadcastChannel is constructed, and that the chat hint tests stay unchanged.
  - satisfies: D3
  - `apps/web/src/agent-execution/components/agent-session/popout.spec.ts` — The opener's existing spec, which gains the watch cases.

### `primitives`

- `apps/web/src/shared/components/ui/dialog.tsx` (existing) — P7 Dialog fill body
  - Adds body?: 'scroll' | 'fill'; the default 'scroll' keeps today's max-h overflow-auto p-4 body.
  - 'fill' renders flex h-[calc(90vh-2.75rem)] min-h-0 flex-col overflow-hidden with no padding, on the body div, so a closed dialog stays hidden.
  - Native showModal, Esc, the close path and focus return are unchanged.
  - satisfies: R3, D6
  - `apps/web/src/shared/components/ui/dialog.tsx:30` `Dialog` — The only overlay primitive; its body div has a max height but no definite one.
  - `apps/web/src/shared/components/ui/dialog.tsx:23` `SIZE_CLASS` — Width per size; 'full' is what the watch overlay uses, unchanged.
  - `apps/web/src/shared/components/ui/dialog.tsx:50` `openerRef` — Returns focus to the opener on every close path; the watch host relies on it.
- `apps/web/src/shared/components/ui/dialog.spec.tsx` (existing) — P7 Dialog fill body
  - Adds tests that body='fill' renders a fixed-height, unpadded, non-scrolling body with the header outside it, and that a closed fill dialog stays closed.
  - The default body keeps overflow-auto p-4; the native close, Esc and focus tests are kept.
  - satisfies: D6
  - `apps/web/src/shared/components/ui/dialog.spec.tsx` — Dialog's existing spec, which gains the fill-body cases.

### `cr-page`

- `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.tsx` (existing) — P6 Step card watching row
  - Replaces RunThread with a WatchHost row keyed `${record.id}:${conversationId}`, with sessionKey runThreadKey(conversationId) and the title 'Watching the run: <role>'.
  - A key change, or chatOpen swapping in StepChat, unmounts the host and closes an open overlay.
  - Stores the offer and step-ins with the record id they were fetched for, and treats a result for another record as not yet loaded.
  - Passes a fallbackFocus that focuses an enabled StepInBar control, else the panel section (tabIndex -1, aria-label 'Step in').
  - StepInBar, StepChat and RunCopyPanel stay outside the host, unchanged.
  - satisfies: R1, R4, D2, D5
  - `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.tsx:113` `RunThread` — Rendered inline whenever the chat is not open; it is replaced by the WatchHost row.
  - `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.tsx:105` `chatOpen` — Swaps the run view for StepChat when the run parks for the person.
  - `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.tsx:67` `fetchStepInOffer` — Reads the offer for record.id; its result is now tagged with that record.
  - `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.tsx:101` `conversationId` — Falls back to offer?.conversationId, which can belong to the previous record while loading.
- `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.spec.tsx` (new) — P6 Step card watching row
  - Proves the card shows the collapsed row and no thread rows, with StepInBar and copies on the card and their callbacks working.
  - Proves an open overlay closes on a record change, a conversation change, a park into StepChat and a delayed stale offer, with focus moving to the fallback.
  - satisfies: R1, R4, D2, D5
- `apps/web/src/change-requests/components/cr-detail/step-in/RunThread.tsx` (removed) — P6 Step card watching row
  - Removed: its own useSession and Thread composition is replaced by the base conversation through WatchView.
  - `apps/web/src/change-requests/components/cr-detail/step-in/RunThread.tsx:18` `RunThread` — Composes useSession with runThreadSource and renders Thread inline with no height bound.
- `apps/web/src/change-requests/components/cr-detail/step-in/RunThread.spec.tsx` (removed) — P6 Step card watching row
  - Removed with RunThread; its logged-and-live row case moves to WatchView.spec.tsx.
  - `apps/web/src/change-requests/components/cr-detail/step-in/RunThread.spec.tsx` — Tests RunThread's logged steps, room join and live appends.
- `apps/web/src/change-requests/lib/runThreadClient.ts` (existing) — P6 Step card watching row
  - Removes runThreadSource, which only RunThread used (knip would flag it); runThreadKey stays for StepChat and the watching row.
  - `apps/web/src/change-requests/lib/runThreadClient.ts:19` `runThreadSource` — Builds RunThread's event source over the conversation's events route; nothing else uses it.
  - `apps/web/src/change-requests/lib/runThreadClient.ts:15` `runThreadKey` — Builds the step:<id> session key StepChat already uses; it is kept.
- `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` (new) — P6 Step card watching row, P1 Watch host, P2 Read-only watch view, P4 Conversation window watch mode, P7 Dialog fill body
  - The change request page smoke spec: a long scripted headless run shows the collapsed row, at a fixed height, and no thread rows.
  - Watch the run opens a dialog titled with the role. Only the thread scrolls (the body's scrollHeight equals its clientHeight); it follows the bottom, and 'N new' appears when scrolled up.
  - Esc closes the dialog and returns focus to 'Watch the run'. New window opens /conversations/<id>?watch=1 with no textbox, and StepInBar stays on the card.
  - Stages and clears the worker's subscription stub as person-ask.spec.ts does. No scripts or seed files are added.
  - satisfies: R1, R2, R3, R4, D3, D4, D6, D7

## Other artifacts

None.

## Interface changes

- **Conversation route watch mode** — GET /conversations/<id>?watch=1&role=<display> (web page) renders the read-only WatchView for every purpose. Without watch it is unchanged. The api reads it uses (GET /api/conversations/:id and /events) and their 401/403/404 answers are unchanged; a failed read renders LoadError.
  - `apps/web/app/(agent-execution)/conversations/[id]/page.tsx` `ConversationPopOutPage` — The server page gains the searchParams watch branch.
  - `apps/web/src/agent-execution/components/agent-session/popout.ts` `watchPopOutPath` (proposed) — Builds the watch-mode URL.
- **Dialog body prop** — Dialog gains body?: 'scroll' | 'fill' (default 'scroll'); 'fill' gives a fixed-height, unpadded, non-scrolling body.
  - `apps/web/src/shared/components/ui/dialog.tsx` `Dialog` — The only overlay primitive; its props gain body.
- **useWatchWindow** — A new opener hook: open(role?) opens or focuses the window named rogo-watch-<id> from the click without reloading an open one; blocked is true when the open fails. It uses no BroadcastChannel.
  - `apps/web/src/agent-execution/components/agent-session/popout.ts` `useWatchWindow` (proposed) — The watch opener beside usePopOut.
- **ConversationBase internal props** — An internal base view with headerEnd (a non-shrinking slot beside the status line) and passive (Thread's passive rows, no composer). Only Conversation and WatchView use it; ConversationProps is unchanged for consumers.
  - `apps/web/src/agent-execution/components/conversation/Conversation.tsx` `ConversationProps` — The public props, which stay as they are while the body moves.
  - `apps/web/src/agent-execution/components/conversation/Conversation.tsx:124` `Conversation` — Today's base view, whose body moves into the new ConversationBase.tsx.

## Data model changes

None.

## Analyses

### Threat model (STRIDE)

Not demanded.

### Failure matrix

| Dependency | Mode | Behaviour | Resolution |
| --- | --- | --- | --- |
| Browser window.open for the watch window | timeout | window.open returns at once, but the new window's page load can hang. The opener is unaffected, and its row and overlay keep working. | mitigation — The window is a standalone route that loads on its own, and the next click focuses or reopens it by name. |
| Browser window.open for the watch window | error | The popup is blocked (null) or open throws, so the watch window does not exist. (cites `apps/web/src/agent-execution/components/agent-session/popout.ts` `usePopOut`) | mitigation — useWatchWindow sets blocked, and WatchHost shows the blocked note with 'Watch here', which opens the overlay. |
| Browser window.open for the watch window | partial_failure | A handle comes back, but the window is on an auth redirect or was closed, so reading its location fails or the handle is stale. | mitigation — Location reads are guarded. A closed or lost handle is acquired again by name with an empty URL and navigated only when blank, so an open viewer is never reloaded. |
| Conversation events read and socket (useConversation) | timeout | The first events read or the socket connect is slow, and the watch view shows Connecting with an empty thread. (cites `apps/web/src/agent-execution/components/conversation/useConversation.ts` `useConversation`) | mitigation — The status line shows Connecting. The view stays read-only, and the hook's since-cursor read fills the thread once it answers. |
| Conversation events read and socket (useConversation) | error | The read fails (401/403/404/5xx), and conversation.error is set. | mitigation — ConversationBase shows the error banner. passive and readOnly keep every write control out whatever the error, and closing the overlay unmounts the follower. |
| Conversation events read and socket (useConversation) | partial_failure | The socket drops mid-run and events are missed. (cites `apps/web/src/agent-execution/components/conversation/useConversation.ts` `reconnecting`) | mitigation — The hook's reconnecting state shows the Reconnecting banner, and catch-up reads the events since the last cursor, deduplicated. |
| Watch window page read (pageRead of /api/conversations/:id) | timeout | The server render waits on the read, and the window shows the browser's loading state with no components mounted. (cites `apps/web/src/shared/lib/pageRead.ts` `pageRead`) | mitigation — Nothing writable can mount before the read; watch mode is chosen from the URL as soon as the read returns. |
| Watch window page read (pageRead of /api/conversations/:id) | error | The read fails or is denied. (cites `apps/web/app/(agent-execution)/conversations/[id]/page.tsx` `LoadError`) | mitigation — Only LoadError renders; no purpose pop-out is chosen. |
| Watch window page read (pageRead of /api/conversations/:id) | partial_failure | The read succeeds, but the access read or the follower in the window later fails. | mitigation — readOnly and passive come from watch mode, not from access, so a failed or pending access read never exposes a write control. The follower error shows in the banner. |
| Step-in offer and list fetch (fetchStepInOffer, listStepIns) | timeout | The offer has not answered, so there is no conversationId for the new record yet. (cites `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.tsx` `fetchStepInOffer`) | mitigation — No host renders until the conversation is known; results tagged for another record count as not yet loaded. |
| Step-in offer and list fetch (fetchStepInOffer, listStepIns) | error | The fetch fails, and the panel's error state is set. | mitigation — StepInBar shows the error as today. The host keeps the last known conversation for the same record, and its key is unchanged. |
| Step-in offer and list fetch (fetchStepInOffer, listStepIns) | partial_failure | A delayed offer for the previous record arrives after the record changed, which could point the row at the old run. | mitigation — The offer and step-ins are stored with their record id and ignored when it differs. The host's record:conversation key closes any overlay that was open on the old run. |
| localStorage window placement | timeout | localStorage is synchronous and cannot time out; the window opens at whatever placement was read. | mitigation — Not applicable beyond the synchronous call; open still happens inside the click. |
| localStorage window placement | error | Site data is blocked, so the read or write throws. (cites `apps/web/src/agent-execution/components/agent-session/popout.ts` `readPlacement`) | mitigation — readPlacement and writePlacement catch it; the window opens at the default size. |
| localStorage window placement | partial_failure | A stored geometry is from a monitor that is no longer attached, or is malformed. | mitigation — readPlacement keeps only sane numbers, so the window opens on screen. |

### Capacity math

Not demanded.

## Verification

| Requirement | Method | AC shape | Strategy | Specs |
| --- | --- | --- | --- | --- |
| R1 | test | example | WatchHost.spec and StepInPanel.spec render the row with no thread rows; the smoke spec sees a fixed-height collapsed row on a long running step. | `apps/web/src/agent-execution/components/conversation/WatchHost.spec.tsx`, `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.spec.tsx`, `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` |
| R2 | test | lifecycle | 'Watch the run' opens a full dialog titled 'Watching the run: <role>'; Esc and × close it and return focus. | `apps/web/src/agent-execution/components/conversation/WatchHost.spec.tsx`, `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` |
| R3 | test | invariant | dialog.spec proves the fill body is bounded. The smoke spec proves only the thread scrolls, that it follows the bottom, and that 'N new' appears when scrolled up. | `apps/web/src/shared/components/ui/dialog.spec.tsx`, `apps/web/src/agent-execution/components/conversation/WatchView.spec.tsx`, `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` |
| R4 | test | invariant | WatchView.spec finds no input or write control; StepInPanel.spec and the smoke spec keep StepInBar, StepChat and copies on the card, outside the overlay. | `apps/web/src/agent-execution/components/conversation/WatchView.spec.tsx`, `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.spec.tsx`, `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` |
| D1 | test | invariant | Conversation.spec: Watch and New window appear under the default and a custom statusLine, and are disabled with no id. WatchView.spec: no Watch inside a watch view. | `apps/web/src/agent-execution/components/conversation/Conversation.spec.tsx`, `apps/web/src/agent-execution/components/conversation/WatchView.spec.tsx` |
| D2 | test | example | StepInPanel.spec shows the collapsed row; Conversation.spec shows a consumer's inline thread, composer and slots unchanged. | `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.spec.tsx`, `apps/web/src/agent-execution/components/conversation/Conversation.spec.tsx` |
| D3 | test | protocol | popout.spec: a distinct name and path, focus without navigating, reopening, a reported block and no BroadcastChannel. WatchHost.spec: the 'Watch here' fallback. page.spec: watch dispatch. Smoke spec: the window opens. | `apps/web/src/agent-execution/components/agent-session/popout.spec.ts`, `apps/web/src/agent-execution/components/conversation/WatchHost.spec.tsx`, `apps/web/app/(agent-execution)/conversations/[id]/page.spec.tsx`, `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` |
| D4 | test | invariant | WatchView.spec covers access pending, failed and write:true with real question, permission, approval and proposal rows. page.spec covers headless_run, cr_step, target_chat and generic purposes. The smoke window has no textbox. | `apps/web/src/agent-execution/components/conversation/WatchView.spec.tsx`, `apps/web/app/(agent-execution)/conversations/[id]/page.spec.tsx`, `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` |
| D5 | test | lifecycle | WatchHost.spec: no room join while closed, and release on close. StepInPanel.spec: the overlay closes on a record or conversation change, a park into StepChat and a stale offer. | `apps/web/src/agent-execution/components/conversation/WatchHost.spec.tsx`, `apps/web/src/change-requests/components/cr-detail/step-in/StepInPanel.spec.tsx` |
| D6 | test | invariant | dialog.spec checks the fill body contract; the smoke spec checks the body's scrollHeight equals its clientHeight while the thread scrolls. | `apps/web/src/shared/components/ui/dialog.spec.tsx`, `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts` |
| D7 | test | example | The listed component specs and the smoke spec in pnpm e2e:smoke cover collapse, open, bounded scrolling with follow and jump, Esc and focus, the read-only window and a custom status line. | `apps/web/test/e2e/change-requests/change-requests/watch-the-run.spec.ts`, `apps/web/src/agent-execution/components/conversation/Conversation.spec.tsx`, `apps/web/src/agent-execution/components/conversation/WatchHost.spec.tsx` |

## Diagrams

None.

## Open questions

None — the detail settled everything it raised.

## Functional areas

- `conversations` — existing, primary: ConversationBase, Conversation, WatchHost and WatchView with their specs, and the conversation route page with its new spec, live in the base conversation's components folder and its route.
- `cr-page` — existing, primary: StepInPanel and its spec, the removed RunThread files, runThreadClient.ts and the change request smoke spec are claimed by the change-requests policy's components/, lib/ and e2e entries.
- `sessions` — existing, touched: The watch window needs its own opener, and popout.ts in components/agent-session is where the pop-out opener lives; it and its spec gain the watch opener.
- `primitives` — existing, touched: The overlay needs a body of definite height so only the transcript scrolls, and Dialog owns that body; dialog.tsx and its spec gain the opt-in fill body.
- `live-view` — existing, touched: The live view's detail panel hosts the step card.
  - no file lands in it: Kept from intake's list: the detail panel hosting the step card is unchanged; the step-in files belong to cr-page.
