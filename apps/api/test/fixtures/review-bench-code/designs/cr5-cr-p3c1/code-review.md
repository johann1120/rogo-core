# Code review — CR-5 One base conversation for every model chat: images, files, shared tools, your message at once

## Verdict

**Approved**

- Approve the I1 folder adapter and its documentation: the code is correct and tested, and nothing is wired to it yet. Phase 3 delivers only I1 and I7, so a person must re-plan phase 1's blocked S2–S10 before phase 3 can close as completed (f1, out of scope).
- Criteria 3, 4, 6 and 7 pass. Invalid ids, kinds and names reject, ENOENT on discovery deliberately returns an empty list, and every other filesystem error rejects to the caller. All four files are in the phase's scope, and reverting I1 removes three unused files and leaves no state.
- Criterion 5 passes: the UUID and FILE_NAME regexes copy FsChatFolders, and the design keeps that adapter separate for target chat.
- Criteria 1–2 fail for I2–I6 (intake message recording and deferral, owner cleanup, the release script, intake shared tools and the base intake pane). None of them has code or a test, because phase 1's turn store and Conversation view are absent; the doer disclosed this.
- write() has two minor publication edge cases. An abort after the rename deletes a copy that was already there (f2), and a published name ending in .part shares the temporary namespace (f3).
- All 73 attested obligations are confirmed and none is disputed, so the verdict approves.

## Findings

- **f1** `_docs/conversations.md:215` · major · design_fit · static_confirmed
  - Phase 3 ships only a folder adapter that nothing calls yet, plus documentation, so none of its three Delivers holds and the phase must not close as completed.
  - I2–I6 have no code or test: owner cleanup, conversation:release, the intake probe, intake shared tools and folder, every-status message recording with deferral, and the base intake pane.
  - plan.yaml marks phase 1 (target-conversation) completed while its S2–S10 are blocked. As a result, ConversationTurns.ts, ConversationTurnStore.port.ts and Conversation.tsx do not exist.
  - The doer disclosed the blockage and cannot fix it within this phase's files, so the finding is out of scope and goes to a person to re-plan.
  - Evidence: The turn service that I2–I6 build on does not exist in the worktree.
  - Evidence: A Glob for apps/api/src/agent-execution/core/conversation-turns/** returns no files.
  - Evidence: plan.yaml marks target-conversation as completed while S2–S10 are blocked, and marks I2–I6 of intake-conversation as blocked.
  - Evidence: A grep finds FsConversationFolders imported only by its spec; nothing in apps/ wires it.
  - ```
    Only I1 is implemented in this phase's current tree.
    ```
- **f2** `apps/api/src/agent-execution/infrastructure/data/disk/conversation-files/FsConversationFolders.ts:84` · minor · correctness · static_confirmed
  - An abort that lands after the rename deletes the destination even when that name already held a published copy, so the folder ends up with no copy where one existed before the call.
  - The rename at line 79 silently replaces an existing file of the same name, and this catch then removes the destination outright.
  - Names are `<id8>-<safe name>` and fixed per attachment, so the same name is rewritten when a folder is rebuilt from recorded turns or a copy is retried.
  - Only the working copy is lost, until the next open; the original attachment is untouched.
  - Evidence: The window is between published = true at line 80 and deadline.throwIfAborted() at line 81, which throws into this catch.
  - Evidence: The spec 'removes a published file if cancellation arrives during rename' covers only an empty folder, never a destination that already existed.
  - ```
    if (published) await rm(destination, { force: true });
    ```
- **f3** `apps/api/src/agent-execution/infrastructure/data/disk/conversation-files/FsConversationFolders.ts:73` · minor · correctness · static_confirmed
  - A later write of a file's base name overwrites a published file whose name ends in .part, then renames it away.
  - FILE_NAME (line 13) accepts `abc12345-notes.txt.part`. Writing that file and then `abc12345-notes.txt` makes the first file the second write's temporary path, so it disappears.
  - With the intended callers, the two names need the same id8 prefix, so this is unlikely in practice; but the adapter's contract allows it.
  - Evidence: The temporary path is built in the same namespace that FILE_NAME admits for published names.
  - Evidence: m2 reported an inline tsx run against the real adapter: readdir went from [abc12345-notes.txt.part] to [abc12345-notes.txt], and reading the first file failed with ENOENT. That run was not repeated here.
  - ```
    const temporary = path.join(folder, `${name}.part`);
    ```
- **f4** `apps/api/src/agent-execution/core/ports/ConversationFolders.port.ts:4` · nit · design_fit · static_confirmed
  - The port accepts every attachment owner kind, including target_chat and work_item, although design.md:166 says target chat keeps its own folder.
  - A caller could create a second target-chat or work-item tree under conversation-files that no planned cleanup owns. A type narrowed to cr_intake, session_ticket and run_conversation would rule that out.
  - ```
    kind: AttachmentOwnerKind;
    ```

## Dropped (uncited)

None — every finding cited a file in the worktree.
