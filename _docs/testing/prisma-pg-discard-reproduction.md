# PrismaPg 7.8.0 late transaction discard

## Observed defect

An interactive transaction can time out while waiting for a pool connection. Prisma retains the
pending driver start and calls the eventual transaction's `rollback()` after reporting the
start timeout. PrismaPg 7.8.0 has already sent `BEGIN`, but that rollback method releases the
connection without sending SQL rollback. The next borrower inherits an open transaction.

Captured locally on 2026-11-12: Node 24.22.2, Prisma client/adapter 7.8.0, pg 8.21.0,
PostgreSQL 18.6, isolated `rogo-e2e-1` database. No production writes were used.

## Reproduction

The retained legacy regression deliberately constructs the unmodified upstream adapter, with a
pool maximum of one, independently of Rogo's compatibility adapter:

```sh
scripts/e2e-stack.sh exec 1 pnpm --filter @rogo/api exec vitest run --project e2e test/e2e/shared/database-runtime.baseline.e2e.spec.ts -t 'legacy E17'
```

1. Connect the upstream `PrismaPg` factory with pool maximum one.
2. Start a default-isolation transaction through the public adapter API.
3. Call its bare `rollback()` without issuing an engine terminal SQL statement.
4. Execute `SELECT 1` through the adapter, representing the next borrower.
5. Start a Serializable transaction on the reused connection.

Actual result: `SET TRANSACTION ISOLATION LEVEL must be called before any query`.
Expected result: the discarded transaction is rolled back before the connection is released;
the next Serializable transaction starts normally. Normal commits must remain committed.

The extracted Rogo runtime reproduced the same failure before the compatibility correction:
`/tmp/freeze-runtime-e17-before.log` recorded 6/6 cases (the E17 characterization and five
preserved runtime transaction/connection-identity cases). The upstream baseline remains in the
suite even after Rogo's runtime changes, so a future dependency upgrade exposes changed upstream
behavior rather than silently retaining an obsolete guard.

## Code sites

- Prisma client 7.8.0: `client-engine-runtime/src/transaction-manager/transaction-manager.ts`,
  `#startTransactionImpl`, source-map lines 154–184. The startup timer races the driver start;
  on timeout the eventual transaction is passed to `rollback()`.
- Prisma adapter-pg 7.8.0: `@prisma/adapter-pg/dist/index.js`, `PgTransaction.rollback()` (published `src/pg.ts` implementation).
  It removes the connection error listener and releases the client, without SQL rollback.
  `startTransaction()` has already executed `BEGIN` and optional isolation selection.

The client site was read from its installed 7.8.0 source map; the adapter site from its published JavaScript and declarations. These are public factory/transaction
contracts; the reproduction does not access private transaction fields.

## Rogo correction and removal condition

DatabaseRuntime owns a compatibility factory over the public SQL adapter interfaces. It keeps
transaction clients checked out through terminal SQL and cleanup. A late/bare discard executes
rollback before release; failed cleanup destroys the client. Existing engine-issued terminal
SQL is tracked so normal completion does not issue another terminal statement. Query/result
conversion remains delegated to the pinned PrismaPg implementation.

Remove the compatibility behavior only after an upstream version supplies the same guarantees,
this retained defect characterization is updated explicitly, and the shared fake/PostgreSQL
lifecycle, actual late-start timeout, codec and normal Prisma transaction contracts pass.
