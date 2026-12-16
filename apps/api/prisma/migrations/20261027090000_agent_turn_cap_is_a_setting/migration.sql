-- The agent row stops owning its turn cap (_plans/agent-run-caps-as-settings.md, 3.2).
--
-- The cap is an operator setting now, named by the unit it counts:
-- `harnesses.headless.maxTurns` / `harnesses.headless.maxToolCalls` for a headless
-- run (frozen per change request) and `sessions.maxTurns` / `sessions.maxToolCalls`
-- for a hosted session. The seed copied the catalog's constant onto every seeded
-- row at every boot, so an edit here never survived one; nothing reads the column
-- once the cap is resolved from the setting. The two fixed-purpose caps (the
-- intake draft's and the golden eval's) live on their catalog profiles, which no
-- row carries.

ALTER TABLE "agent_execution"."agents" DROP COLUMN "max_turns";
