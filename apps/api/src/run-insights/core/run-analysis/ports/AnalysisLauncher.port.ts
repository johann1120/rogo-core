// Starts a model analysis off the asker's path (_plans/cr-retro/run-analysis-service.md, 6.5): a
// Temporal workflow of its own, `run-analysis-<analysisId>`, on the shared task queue.

export interface AnalysisLauncher {
  // Idempotent: an analysis already started is not started twice.
  launch(analysisId: string): Promise<void>;
}
