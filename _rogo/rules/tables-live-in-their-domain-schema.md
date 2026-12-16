---
id: rule.tables-live-in-their-domain-schema
title: A table lives in its domain's schema, and SQL names it
description: Every Prisma model's @@schema is the snake_cased level-1 functional area that owns it, and every raw SQL statement names every Rogo table as schema.table.
kind: rule
status: active
concerns: [persistence, data-model, architecture, boundaries]
activities:
  detailed_design: >
    A new table goes in the schema of the domain whose infrastructure/data adapter writes it —
    level 1 of _rogo/functional-area-list.yaml, snake_cased (work_tracking, change_requests,
    agent_execution, dispatch, governance, models, run_insights, organization, platform, shared) — never in
    public and never in a schema named after a feature. A name that would collide inside the
    domain's schema takes its feature's prefix.
  coder: >
    Give every new model @@schema("<domain>") and list a domain's schema in datasource.schemas
    only when a model uses it. In raw SQL ($queryRaw, $executeRaw, the *Unsafe forms, psql in
    tests and scripts, Grafana's rawSql) name every table schema.table; never rely on the
    search path, and never set one on the role or the database. Moving a table is ALTER TABLE …
    SET SCHEMA in a hand-written migration, checked with prisma migrate diff.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a model in public or in a schema that is no domain, a bare table name in raw SQL, a
    reference to a schema the move retired, or a search_path set to make bare names work; cite
    the file. test/unit/platform/schema-references.spec.ts fails on each.
  code_review_l2: *code-review
  code_review_l3: *code-review
# The high-level design names no files: what this document asks of a design is the
# detailed design's (`detailed_design:`), the rest is judged against the diff (`coder:`, the
# code review keys). The architect's concerns overlap it, so it is excluded by name.
excludeActivities: [solution_architect]
functionalAreas: [database, migrations]
paths:
  - apps/api/prisma/schema.prisma
  - apps/api/prisma/migrations
  - apps/api/src
  - apps/api/scripts
  - apps/api/test
  - apps/web/test
  - docker/grafana/provisioning
  - _rogo/deploy.sh
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Put the model in its domain's schema with @@schema, and qualify the table in the SQL as schema.table.
denyHint: A table outside its domain's schema, or raw SQL naming a table without its schema; name the file.
owner: platform
---

## Statement

Every table the change adds or moves lives in the Postgres schema of the functional domain that
owns it. Every raw SQL statement the change adds or edits names every Rogo table with its schema.

- The owning domain is level 1 of `_rogo/functional-area-list.yaml`, snake_cased: the domain
  whose `infrastructure/data/` adapter writes the table.
- `public` holds only Prisma's `_prisma_migrations` and the `vector` extension.
- `governance` owns `governance.known_facts` (`_docs/features/known-facts.md`), the design decisions (`design_decision_revisions`, `design_decision_imports`) and `code_map_revisions`.
- Raw SQL names tables as `schema.table`, and columns as `schema.table.column` where it qualifies
  them.

One exception is allow-listed in the scanner: `_rogo/deploy.sh` reads `change_requests` bare
through `PGOPTIONS`' search path, because it runs from the new commit against a database the
deploy has not migrated yet.

An applied migration is history: it keeps the names it ran with. A test that replays one sets
the path inside its rolled-back transaction.

`test/unit/platform/schema-references.spec.ts` (in `pnpm check`) enforces it over the
repository:

- Rule A: every `schema.object` in SQL resolves.
- Rule B: no bare table name.
- Rule C: no retired `schema.object` in comments, Markdown or YAML.
- Rule C′: no retired schema in SQL.
- Rule D: every `@@schema` a domain with `datasource.schemas` the schemas in use plus `public`.

## Why

The database then says who owns a table the way `apps/api/src/<domain>/` says who owns the code,
so a table's owner is never a guess and a query across domains shows in its text. A bare name
resolves by search path, and two domains may hold a table of the same name (`organization.projects`,
`work_tracking.projects`): the path would pick one silently. Typecheck does not see SQL strings, so
the scanner is what keeps a renamed or moved table from failing only at run time with
`relation … does not exist`.
