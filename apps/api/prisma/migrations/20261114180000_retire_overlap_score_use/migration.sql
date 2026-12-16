-- model-step-tools 13.1: the `overlap_score` ask is retired (its scorer went in 9f618dab1). A stored
-- assignment for its use names a use the catalog no longer knows, read as nothing and warned on
-- every read: remove it.
DELETE FROM "models"."model_uses" WHERE "use_id" = 'ask.overlap_score';
