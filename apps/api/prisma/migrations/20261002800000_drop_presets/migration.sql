-- The `presets` table goes (implementation plan 7.1). Nothing has read it since
-- plan 3.4: a preset is a model entry on a kind that has presets, its slug,
-- chain and parameters on the entry (`model_entries.preset`). Each row it holds
-- was folded into the entry of the same id when model entries came in (1a), so
-- nothing is lost.
--
-- Beyond local this waits for its rollback target: see "Before the first
-- release" in the plan — a deploy older than 3.4 seeds this table at boot.
DROP TABLE "presets";
