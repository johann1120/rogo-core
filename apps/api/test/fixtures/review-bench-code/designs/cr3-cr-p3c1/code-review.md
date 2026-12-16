# Code review — CR-3 Size pages from the shared layout so they fit the browser window

## Verdict

**Approved** · 209 changed line(s)

- Approve: the page-height step, its docs and the CR-3 rollback do what phase 3 asks; the remaining findings are three minors and one nit.
- Criterion 1 passes: R5/D6 are implemented in checkPageHeights, checkOnePageHeight, measurePageHeight and waitForSteadyHeight, the floor rule selects by data-slot/data-fitted-region attributes, and the CR is opened with ?view=pipeline.
- Criterion 2 passes by the design's chosen method: R5/D6 are verified by demonstration, and traceability.md records the planted 909px dashboard FAIL, the blocked-route 'org did not render' FAIL, the CR 'at its floor' skip and the clean six-ok run.
- Criteria 3 and 4 pass with one gap (f2): each Playwright call sits inside the per-page try/catch or a .catch, and the comments mark both as deliberate, but the catch drops the error that caused the FAIL.
- Criterion 5 passes: waitForSteadyHeight repeats the e2e pageHeight.ts logic, which is justified because a plain-node .mjs script cannot import that TypeScript helper.
- Criterion 6 passes: outside _rogo, only scripts/prod-browser-check.mjs, _docs/deploy.md and _docs/environments.md changed, which are the files plan.yaml lists for phase 3.
- Criterion 7 passes: the deploy.md rollback lists every file plan.yaml gives for phases 1-3, in the order consumers-then-shell, then `rogo-deploy rollback shyfox/rogo`, and names the output that shows the old check is back.

## Findings

- **f1** `scripts/prod-browser-check.mjs:551` · minor · correctness · static_confirmed
  - If the first-CR lookup throws, the height step wrongly reports 'no change request visible to the smoke user'.
  - checkChangeRequestPage starts with `let href = null`. When firstChangeRequestHref throws, the catch prints its own FAIL and `return href` gives back null, the same value as a truly empty list.
  - The run still exits 1 because of the card-check FAIL, so this is not a false green. Only the skip line and its deploy.md table entry describe the cause wrongly.
  - Fix: return a value that tells 'lookup failed' apart from 'no CR', and print a line that names the lookup failure.
  - Evidence: Lines 411-457: href is only assigned on success, and the catch at 450 leaves it null. Line 547 maps a null href to the skip at line 551.
  - ```
    skipped  page height: ${name} - no change request visible to the smoke user
    ```
- **f2** `scripts/prod-browser-check.mjs:523` · minor · design_fit · static_confirmed
  - The 'did not render' and 'could not be measured' FAILs throw away the Playwright error, so the line cannot tell a timeout from a network error or an Auth0 redirect.
  - Every other failure path in the script prints error.message and/or page.url(). If the session expired mid-run, the output would show up to six bare render FAILs, and only the screenshots would show why.
  - Evidence: Line 523 is a bare `catch {` with no binding. Lines 451 and 628-634 show the script's other catches printing the message and the URL.
  - ```
      } catch {
        // A failed route must not prevent later pages or the socket verdict.
        failure = rendered ? 'could not be measured' : 'did not render';
    ```
- **f3** `scripts/prod-browser-check.mjs:530` · minor · design_fit · reproduced
  - The height-FAIL screenshot captures the whole document, but the design says it is 'of the viewport'. The deviation has no comment or design note.
  - A full-page capture does not show where the 900px window edge falls, which is the edge the check measures against.
  - Fix: either drop fullPage or record the choice in the design or a comment here.
  - Evidence: design.md:224: 'Saves page-height-<page>.png of the viewport on a FAIL only'. Line 530 passes fullPage: true.
  - Evidence: m2 ran the height functions in Chromium at 1440×900 against a 732px leak and got a 1440×1632 PNG.
  - ```
    .screenshot({ path: path.join(SHOT_DIR, `page-height-${name}.png`), fullPage: true })
    ```
- **f4** `scripts/prod-browser-check.mjs:16` · nit · comments · static_confirmed
  - The new header paragraph sits inside the sentence 'the two pages that matter: … and the live channel those pages depend on:'.
  - As a result, 'those pages' at line 20 now reads as if it refers to the six height pages.
  - Evidence: Lines 6-22: the page list ends at line 14, the new paragraph is lines 16-18, and line 20 continues the earlier sentence.
  - ```
    // After the first-CR card check, six read-only page-height visits measure the
    ```

## Dropped (uncited)

None — every finding cited a file in the worktree.
