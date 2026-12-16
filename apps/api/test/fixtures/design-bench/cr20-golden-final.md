# Design bench — final (2026-11-20)

1 run(s) per scenario; median (min–max) over the runs whose depth matched.

| scenario | runs | designWallMin | costUsd | tokensInM | rejectedSubmits | saClaims | ddClaims | saObligations | ddObligations | ddFailureMatrixRows | saRounds | ddRounds | belowLevelComments |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| rogo-mvp-test/invoice-reminders (full) | 2/2 | 78.84 (60–97.69) | 25.60 (20–31.19) | 116.19 (100.78–131.59) | 5.50 (4–7) | 2 | 94 | 7 | 65 | 15 | 1 (0–2) | 2 | 1 |
| rogo-mvp-test/readme-status (minimal) | 0/0 | – | – | – | – | – | – | – | – | – | – | – | – |

## Runs

- rogo-mvp-test/invoice-reminders CR-21: depth full, 2 req, target bbb, 2 docs; 60 min, $20, 7 rejected submits
- rogo-mvp-test/invoice-reminders CR-20: depth full, 2 req, target ?, 2 docs; 97.69 min, $31.19, 4 rejected submits
