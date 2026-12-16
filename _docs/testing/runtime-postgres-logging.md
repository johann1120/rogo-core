# Bounded PostgreSQL incident evidence

Proved locally on PostgreSQL18.6, 2026-11-12. Production enablement remains a separate
operator configuration action. No production setting was changed by this proof.

## Settings and limits

Use `log_connections=on`, `log_disconnections=on`,
`log_line_prefix='%m [%p] %a %u@%d '`, `log_statement=none`,
`log_duration=off`, `log_min_duration_statement=-1`,
`log_transaction_sample_rate=0`, `log_min_error_statement=panic`,
`log_error_verbosity=terse`, `log_parameter_max_length=0`,
`log_parameter_max_length_on_error=0`.

These settings retain connection identity, transaction warnings and primary errors without
ordinary statement or parameter logging. They do not redact primary error text: an invalid
value, constraint or user-raised error may include sensitive content. Access and retention must
therefore follow the existing private operational-log policy. Never expose these logs or SQL in
public readiness. The watch reads only counts and ages, without query text.

For the isolated proof the Docker local logging driver was explicitly capped at three10MB
files (`--log-driver local --log-opt max-size=10m --log-opt max-file=3`). On managed stacks Alloy
ships stdout to Loki; existing retention is72hours local/develop and30days production. Local
container rotation and Loki retention are independent bounds. Do not enable a second unbounded
PostgreSQL logging collector. Per connection this adds a handful of short connection/end records;
warning/error frequency remains workload dependent. It adds no per-successful-statement records.

## Actual local proof

A throwaway `rogo-freeze-log-proof` container, network disabled and no published ports, ran the
settings above. `PGAPPNAME=freeze-log-proof psql` executed `BEGIN`, a literal sensitive sentinel,
and `ROLLBACK`, then a second session executed `BEGIN`, repeated `BEGIN`, `ROLLBACK`, and division
by zero. The captured log `/tmp/freeze-pg-logging-proof.log` contains2connection-end records,
1already-in-transaction warning and1division-by-zero error, all under the correct application
name. It contains neither the sentinel nor a `STATEMENT:` record. Docker inspect confirmed the
three10MB limit. Both sessions exited; the container and its anonymous volume were removed.

## What this can establish

A repeated-BEGIN warning proves a connection was already in a transaction. Connection-end and
unexpected-disconnect records can locate a suspect session and time. The warning itself cannot
prove whether a write committed, rolled back, or belonged to the intended transaction. An ordinary
successful `ROLLBACK` is deliberately not logged by these settings. Runtime disposal contracts
and application transaction-failure/sweep observations provide the complementary evidence;
transaction safety belongs to DatabaseRuntime, never to this collector.

This proof does not resolve historical production data loss (H6). Establishing that would require
retained business/audit evidence for the actual affected writes. A local reproduction or an
absence of warnings cannot prove that no data was lost.

Reference: [PostgreSQL logging settings](https://www.postgresql.org/docs/18/runtime-config-logging.html).

The process-scoped watch also retains at most 10 oldest idle-transaction details: backend PID,
server state, age and PostgreSQL numeric query fingerprint (explicitly null when unavailable).
It never reads SQL text. These details appear only in private operational snapshots/logs;
metrics labels and public readiness remain aggregate-only.
