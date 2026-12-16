# Review bench corpus: behaviour claims in code reviews

Labelled claims a code reviewer made, or that its findings imply, about how code behaves: whether
an error can escape, whether code is reached, what happens to a failure, and whether stored data is
kept. It is the code-review counterpart of `../review-bench/` (`_plans/design-review-rework/verified-review-cycle.md`,
item 11.3). The layout, `corpus.json` and the claim wire shape are the ones `../review-bench/README.md` defines.
Only the four kinds below are new.

```
review-bench-code/
  corpus.json                  designs (code-review deliveries on record) + the findings claims came from
  designs/<designId>/          code-review.md (final-review.md for a cr_reviewer delivery) and result.json,
                               byte-for-byte from the CR branch's step folder at `commit`
  claims/<designId>.json       labelled claims, checked against the design's baseSha
```

## The four kinds

`subject.path` is repo-root-relative and exists at `baseSha`; `subject.symbol` names what the claim is about.

| kind | subject.symbol | expected |
| --- | --- | --- |
| `can_throw` | a function or method | `true`: an error can escape it to its caller (a `throw`, or a call/await it does not catch). `false`: nothing can |
| `reachable` | a function, handler or export | `{ "reachable": boolean, "from"?: string }`. With `from` (a symbol or `path:line`): reached when `from` runs. Without: called from anywhere outside its own declaration and tests |
| `failure` | a call that can fail | `{ "outcome": "propagates" \| "caught_logged" \| "caught_silent" \| "retried", "within"?: string }`, where `within` is the enclosing function |
| `retention` | a store: Map/Set/array field, file, directory | `{ "retained": boolean, "after": string }`. After the event `after`, what it holds is still kept (`true`) or removed (`false`) |

`label` is `true` when the claim holds at `baseSha`. `confirmedBy` quotes `path:line` at `baseSha`. A false claim that is
a finding carries `findingIds`. `locators` say where the review states the claim (`code-review.md:<line>`,
`final-review.md:<line>` or `result.json`). A balancing claim the review does not state lists the repo place instead.

## How baseSha was chosen

A phase's code is committed only after its code review approves. The tree a review read was the developer's
uncommitted worktree, so `baseSha` is always a commit that exists:

- For an approve round (CR-3 phase 3, CR-5 phases 3–5), it is the phase's `[CR-n] Phase k` commit. Nothing changed
  between the review and that commit, so the reviewer's claims are labelled against what it read.
- For CR-15 phase 2 code review cycle 1 (a revise round), it is the phase as landed (`cc984cbc`, after cycle 2's fix).
  The claim that `requestsOfRollout` is not reached is false there.
- For CR-15's final review cycle 1 (`cr_reviewer`), it is the commit of its fix (`0a62ad3c`). The review read
  `cc984cbc`, where a `null` rollout line did throw (`cr15-cr-p2c1-k03` is true). After the fix it no longer does
  (`cr15-fr-c1-k01` is false).

Every label was read in the code at `baseSha` (`git show <sha>:<path>`, `git grep <pattern> <sha>`). A claim that
could not be confirmed was left out, not guessed.
