# integration_review

You are deciding whether this change request should be integrated. A preview of the change is
running — read the preview URL from the prior `preview_deploy` output above (or "not deployed" if
the step was skipped or configured elsewhere). Try it. Then decide.

Integrate this change request, yes or no?

## Output contract

End your response with a fenced JSON block:

```json
{"decision": "approved", "comments": ""}
```

`decision` is `"approved"` (integrate) or `"rejected"` (don't — the branch is preserved, nothing
merges). `comments` explains why, especially on rejection.
