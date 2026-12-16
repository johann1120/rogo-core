-- Overlap scores are worked out in sync by the decision (_plans/inline-overlap-scoring.md):
-- nothing queues a scoring job, asks a model for one or stores a pair score any more.
DROP TABLE IF EXISTS dispatch.overlap_scoring_attempts;
DROP TABLE IF EXISTS dispatch.overlap_scoring_jobs;
DROP TABLE IF EXISTS dispatch.dispatch_overlap_score_budget;
DROP TABLE IF EXISTS dispatch.dispatch_overlap_scores;
