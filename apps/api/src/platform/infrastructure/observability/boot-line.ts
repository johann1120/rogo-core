// The one boot line each process writes once it is up (run-logging 15.5): `app.started` (the api)
// and `worker.started` (the worker), at info. It names what this process is running — the SHA,
// the version, the log level, NODE_ENV, the task queue, whether OTel exports, whether agent
// content is captured — and which of its loops are on, each with its interval as read at boot
// (a global settings override wins over env, settings-registry 6.2). A loop at 0 is off and is
// listed under `loopsOff`.

import { env } from '../../../env.js';
import { API_VERSION } from '../../../version.js';

export function bootLineFields(loops: Readonly<Record<string, number>>): Record<string, unknown> {
  const entries = Object.entries(loops);
  return {
    sha: env.DEPLOY_SHA,
    version: API_VERSION,
    logLevel: env.LOG_LEVEL,
    nodeEnv: env.NODE_ENV,
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    otel: env.OTEL_ENABLED,
    captureAgentContent: env.CAPTURE_AGENT_CONTENT,
    loops: Object.fromEntries(entries.filter(([, ms]) => ms > 0)),
    loopsOff: entries.filter(([, ms]) => ms <= 0).map(([name]) => name),
  };
}
