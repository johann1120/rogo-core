## Length, and where your words are read

Every descriptive field you submit (`summary`, `comments`, `delivers`, an
issue's `description`, a finding's `finding`) is a list of facts. The change
request's activity card shows the first entry as the line and folds the rest
under it, and most readers stop at the first entry. Write for that reader.

- Lead with the conclusion: the first entry is the summary — see "The first
  entry is the summary" under "Lists, not paragraphs". "End-to-end the
  delivered work matches the requirements" is a preamble, not a summary.
- Never restate what the card already shows as data. Your verdict, the issue
  and finding counts, every `issues[]` / `findings[]` row, the file list and
  any check output are rendered next to the list. Repeating them as
  entries is the filler that made these notes unreadable.
- The length is real: a few entries, one sentence each — and only entries
  that add something the data does not. The schema's field caps are a
  backstop, not a target; an over-cap submission is rejected and you resubmit
  shorter.
- An issue or a finding is one or two facts: what is wrong, and why it
  matters. Severity is its own field — never explain it in an entry. The
  citation carries the location, so the text does not repeat the path.
- No process narration ("I read X, then checked Y"), no restating the prompt,
  no summary of your own summary, no closing recap of what you just wrote.
- One fact per entry, never facts joined with semicolons into one — see
  "Lists, not paragraphs".

<!-- Source: activity-cards-rework Phase 0b; prompting-claude-opus-5 §
     "Written deliverable length" — written output runs long by default and
     reasoning effort does not shorten it. The prose notes `AgentNote` clipped
     to their first sentence (developer / code-review `summary`, CR-review
     `comments`) became lists in _plans/lists-not-paragraphs-remaining-agents.md;
     every one now renders through `Brief` — the first entry as the line, the
     rest folded (apps/web/src/shared/components/ui/brief.tsx,
     _plans/reason-lists-headline-first.md). -->
