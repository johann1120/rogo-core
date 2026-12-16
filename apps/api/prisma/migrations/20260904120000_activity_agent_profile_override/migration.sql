-- execution-profiles D1 — a per-assignment execution profile override.
--
-- NULL = run the agent row's own profile. Deliberately a plain VARCHAR and not
-- an FK: execution profiles are code (core/domain/profile-catalog.ts), and a
-- table mirroring the catalog would be a second source of truth kept in sync by
-- a seed job. An unknown id fails loud when the assignment resolves.
ALTER TABLE "activity_agents" ADD COLUMN "profile_id" VARCHAR(100);
