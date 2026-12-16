-- cr-test-must-not-merge Phase 1 — a change request states whether
-- `cr_closer` may land its branch on the target branch.
--
-- True is the real-world path and the default, so every existing row keeps
-- merging. A test harness (cr:test, cr:drive) creates its CR with false: the
-- branch is pushed and a PR opened, nothing is merged, and the same scenario
-- can run again and again against a target branch it never moves.

ALTER TABLE "change_requests" ADD COLUMN "auto_merge" BOOLEAN NOT NULL DEFAULT true;
