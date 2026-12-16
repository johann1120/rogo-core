# Functionality-map bootstrap — RETIRED

This prompt has been replaced by the global **`rogo-*` skills** in `~/.claude/skills/`
(`rogo-setup`, `rogo-code-map`, `rogo-documents`), which do the same job with the
verify loop built in and write the compiler's real format — the central list
`_rogo/functional-area-list.yaml` defining the functional areas, and per-folder
`_rogo/policy.yaml` files pointing at them.

To use them inside a target repository:

```bash
export ROGO_REPO=/path/to/rogo-mvp           # in your shell profile — the skills run the lints from here
cd <repo-path> && claude                     # then: /rogo-setup   (first run or refresh)
pnpm code-map:lint <repo-path> --unclaimed   # verify, from the Rogo repo
pnpm documents:lint <repo-path>
```

Do not re-add the prompt. Two copies of these instructions drift, and the schema
moved on: the per-functional-area `functional-areas.yaml` files it wrote are gone and
not read (not to be confused with the central list `_rogo/functional-area-list.yaml`,
which is the source of every definition), `rigor` became a floor, and policy labels
(`sensitivity`, `maturity`, `contractSurface`) did not exist when this prompt was
written.
