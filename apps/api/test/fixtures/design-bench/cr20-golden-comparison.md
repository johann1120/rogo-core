# Design bench — baseline (2026-11-07) vs final (2026-11-20)

| scenario | number | baseline | final | change |
|---|---|---|---|---|
| rogo-mvp-test/invoice-reminders | designWallMin | 98.37 (60–136.74) | 78.84 (60–97.69) | -19.52 |
| rogo-mvp-test/invoice-reminders | costUsd | 31.93 (20–43.86) | 25.60 (20–31.19) | -6.33 |
| rogo-mvp-test/invoice-reminders | tokensInM | 131.59 | 116.19 (100.78–131.59) | -15.41 |
| rogo-mvp-test/invoice-reminders | rejectedSubmits | 7 | 5.50 (4–7) | -1.50 |
| rogo-mvp-test/invoice-reminders | saClaims | 2 | 2 | +0 |
| rogo-mvp-test/invoice-reminders | ddClaims | 94 | 94 | +0 |
| rogo-mvp-test/invoice-reminders | saObligations | 7 | 7 | +0 |
| rogo-mvp-test/invoice-reminders | ddObligations | 65 | 65 | +0 |
| rogo-mvp-test/invoice-reminders | ddFailureMatrixRows | 15 | 15 | +0 |
| rogo-mvp-test/invoice-reminders | saRounds | 2 | 1 (0–2) | -1 |
| rogo-mvp-test/invoice-reminders | ddRounds | 2 | 2 | +0 |
| rogo-mvp-test/invoice-reminders | belowLevelComments | 1 | 1 | +0 |
| rogo-mvp-test/readme-status | designWallMin | – | – | – |
| rogo-mvp-test/readme-status | costUsd | – | – | – |
| rogo-mvp-test/readme-status | tokensInM | – | – | – |
| rogo-mvp-test/readme-status | rejectedSubmits | – | – | – |
| rogo-mvp-test/readme-status | saClaims | – | – | – |
| rogo-mvp-test/readme-status | ddClaims | – | – | – |
| rogo-mvp-test/readme-status | saObligations | – | – | – |
| rogo-mvp-test/readme-status | ddObligations | – | – | – |
| rogo-mvp-test/readme-status | ddFailureMatrixRows | – | – | – |
| rogo-mvp-test/readme-status | saRounds | – | – | – |
| rogo-mvp-test/readme-status | ddRounds | – | – | – |
| rogo-mvp-test/readme-status | belowLevelComments | – | – | – |

## Inputs

- rogo-mvp-test/invoice-reminders: baseline [depth full, 2 req, target abc123def, 2 docs · depth full, 2 req, target abc123def, 2 docs · depth full, 2 req, target abc123def, 2 docs] — final [depth full, 2 req, target bbb, 2 docs · depth full, 2 req, target ?, 2 docs]
- rogo-mvp-test/readme-status: baseline [depth full, 2 req, target ?, 2 docs] — final []
