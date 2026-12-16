# Design bench — baseline (2026-11-07)

3 run(s) per scenario; median (min–max) over the runs whose depth matched.

| scenario | runs | designWallMin | costUsd | tokensInM | rejectedSubmits | saClaims | ddClaims | saObligations | ddObligations | ddFailureMatrixRows | saRounds | ddRounds | belowLevelComments |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| rogo-mvp-test/invoice-reminders (full) | 2/3 | 98.37 (60–136.74) | 31.93 (20–43.86) | 131.59 | 7 | 2 | 94 | 7 | 65 | 15 | 2 | 2 | 1 |
| rogo-mvp-test/readme-status (minimal) | 0/1 | – | – | – | – | – | – | – | – | – | – | – | – |

## Runs

- rogo-mvp-test/invoice-reminders CR-20: depth full, 2 req, target abc123def, 2 docs; 136.74 min, $43.86, 7 rejected submits
- rogo-mvp-test/invoice-reminders CR-21: depth full, 2 req, target abc123def, 2 docs; 60 min, $20, 7 rejected submits
- rogo-mvp-test/invoice-reminders CR-22: depth full, 2 req, target abc123def, 2 docs; 136.74 min, $999, 7 rejected submits — **depth not the expected one: left out**
- rogo-mvp-test/readme-status CR-20: depth full, 2 req, target ?, 2 docs; 39.05 min, $12.67, 3 rejected submits — **depth not the expected one: left out**

## Failed

- rogo-mvp-test/readme-status: run 1: FAIL
