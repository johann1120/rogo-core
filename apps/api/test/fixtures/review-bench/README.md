# Review bench corpus

The measuring corpus for `_plans/design-review-rework/verified-review-cycle.md` (Phase 0, 0.1–0.3).
`pnpm review:bench` (`apps/api/scripts/review-bench.ts`) runs a candidate check over it.

## Layout

```
review-bench/
  corpus.json                 findings + designs (the index)
  designs/<designId>/         the delivered files, byte-for-byte from the CR branch's step folder
    detailed-design.md
    result.json
  claims/<designId>.json      labelled claims about existing code (0.2)
```

## `corpus.json`

```jsonc
{
  "version": 1,
  "designs": [
    {
      "id": "cr15-dd1",                 // <cr>-dd<cycle>
      "cr": "CR-15",
      "repo": "rogo-mvp",
      "cycle": 1,
      "branch": "origin/feature/cr-15-…",
      "commit": "31c32daa…",            // full SHA the files were taken from
      "stepPath": "_rogo/change-requests/CR-15-…/steps/default-cr-4--detailed_design/cycle-1",
      "baseSha": "b45b9e91…",           // full SHA the design's claims are checked against
      "files": { "design": "designs/cr15-dd1/detailed-design.md", "result": "designs/cr15-dd1/result.json" }
    }
  ],
  "findings": [
    {
      "id": "cr15-r1-c1",               // <cr>-r<round>-<commentId>
      "cr": "CR-15",
      "gate": "detailed_design_review_l3",
      "round": 1,
      "commentId": "c1",
      "obligation": "check.side-effects#3",   // the disputed obligation, when the finding names one
      "designId": "cr15-dd1",           // the design the finding was raised against
      "text": "…the finding as the reviewer wrote it…",
      "class": "M",                     // M | V | K | X | D  (research-ideas.md §2.2)
      "origin": "round1",               // round1 | new_from_fix | present_earlier | repeat
      "mappedKind": "fields",           // M only: the claim kind that settles it, or null when none does (omission, no file named)
      "claimIds": ["cr15-dd1-k03"],     // the false labelled claim(s) in claims/<designId>.json this finding is about
      "evidence": "file:line quotes at the base SHA"
    }
  ]
}
```

## `claims/<designId>.json`

The claim shape is the wire shape Phase 1.1 adds (`claimsShape`), plus the label:

```jsonc
[
  {
    "id": "cr15-dd1-k03",
    "kind": "fields",                   // exists | fields | order | setting | command | shell_flag | area | doc_fact
    "statement": "harness.run.error carries harness, provider, model, errorClass and reason",
    "subject": { "path": "apps/api/src/…/AcpHeadlessRunner.ts", "symbol": "harness.run.error" },
    "locators": ["detailed-design.md:175"],   // where the DESIGN states it (a doer's own claim instead lists the repo places that show it)
    "expected": ["harness", "provider", "model", "errorClass", "reason"],
    "label": false,                     // true = holds at baseSha, false = does not
    "findingIds": ["cr15-r1-c5"],       // false claims: the finding(s) it is
    "confirmedBy": "AcpHeadlessRunner.ts:1123-1138 — fields runLog, err, provider, model, errorClass, sessionId"
  }
]
```

Every label was confirmed by reading the code at `baseSha`. A claim whose label could not be confirmed is
left out, not guessed.

`expected` per kind: `exists` → `true`; `fields` → the field list; `order` → `[firstLocatorOrSymbol, secondLocatorOrSymbol]`;
`setting` → the default value; `command` → `{ script, flag? }`; `shell_flag` → `{ flag, value }`;
`area` → the functional-area id; `doc_fact` → the quoted text.
