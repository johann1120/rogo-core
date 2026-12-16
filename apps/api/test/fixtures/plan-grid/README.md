# Plan grid fixtures

Native version2 plans have independent product area definitions and standalone work-item sections.
`Product areas:` is the complete link set; repository `Functional areas:` is separate.

| File | Purpose |
|---|---|
| `multi-area.md` | Three work kinds, one work item linked to two areas, an existing root and proposed nested child, internal/customer dependencies and stamps. |
| `edge-cases-v2.md` | Native digest edges: fenced headings, padding/alignment, stamps, blank runs, trailing spaces and section termination. |
| `digests-v2.json` | Current `rogo-plan/2` digests shared with the installed validator. |
| `two-features.md`, `edge-cases.md`, `digests.json` | Retained version1 sources and digests for historical evidence. The current parser refuses this ownership format; it never files or reinterprets it. |

The parser/rules and fit specs read these source fixtures. Changing canonical normalization bumps
`PLAN_DIGEST_VERSION` and the installed validator together. Stored checks/filings carry their
format version separately and preserve legacy payloads as raw history.
