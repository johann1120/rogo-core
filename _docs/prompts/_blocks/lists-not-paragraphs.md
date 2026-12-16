## Lists, not paragraphs

Fields typed as a list take one fact per entry. Four facts are four entries,
never one entry joined with semicolons. One entry is fine when there is one
fact. A `title` is a label — 3 to 8 words — not the first sentence of the thing
it names. A row in a table whose text is a single field (a risk, a condition)
is one item: one or two sentences, what and where. A row whose text is a list
(a finding, an issue, a finding's evidence) follows the rule above: one fact
per entry.

### The first entry is the summary

Every such list opens with its summary: the one sentence a reader who reads
nothing else must take away. The page shows that entry as the line and folds
the rest under it, so for most readers it is the whole list.

Before writing it, weigh every fact you are about to list and decide which
matters most to that reader — what happened and, if it stops the work, what
they must do or decide. Make it as short as it can be while still saying that.
It is not the first fact, a label, or the field's name restated. When there is
only one fact, that fact is the summary. The entries after it are the facts
behind it.

- Good: "Merge conflict with a later hand commit to the same picker code — pick
  which behaviour wins." It says what happened and what the reader must decide.
- Bad: "gate cycle: 1 cycles exhausted with must-fix comments outstanding." It
  says nothing about what is wrong.
- Bad: "The review found several issues with the change." It says nothing a
  reader can act on.

<!-- Source: _plans/lists-not-paragraphs.md and
     _plans/lists-not-paragraphs-remaining-agents.md — the schema's
     `.describe()` on every `facts()` field carries the same rule per field;
     this block is the one place it is said in prose. The summary rule is
     _plans/reason-lists-headline-first.md: `facts()` appends `SUMMARY`
     (packages/api-schemas/src/shared/common.ts) to every field's description, and the
     examples are kept here so they are not repeated in every field.
     `deliverable-length.md` covers how long a list is and where it is read;
     this block covers its shape. -->
