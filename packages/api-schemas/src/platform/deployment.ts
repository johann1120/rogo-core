import { z } from 'zod';

// Which Rogo instance this is and how its running build compares with the images rogo-admin
// has built (_plans/deploy-instances.md, Phase 3). `GET /api/deployment` answers it; the shell
// shows the name beside the logo and opens the image list from it (Phase 4). Read-only: nothing
// here deploys, rolls back or changes update policy.
//
// The answer comes from a file, never from a call: rogo-admin's agent on the box writes the
// instance's deployment snapshot into the instance folder, and the api reads it (Security
// boundary — an instance never connects to the admin). Nothing in this contract names a path,
// an address or anything else of the admin's.

// The build identity the web server passes for itself, as it reads it from its own `DEPLOY_SHA`.
// Anything that is not a full 40-hex SHA (`dev`, `unknown`, a short SHA) means "not an image".
export const DEPLOYMENT_WEB_SHA_PARAM = 'webSha';

export const deploymentTracksSchema = z.enum(['own', 'all']);
export type DeploymentTracks = z.infer<typeof deploymentTracksSchema>;

// `GET /api/deployment?page=&size=&tracks=&webSha=`.
export const deploymentQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    size: z.coerce.number().int().min(1).max(50).default(20),
    // own: the instance's release track only (the eligible rows); all: development builds too,
    // which never make a production instance read as behind.
    tracks: deploymentTracksSchema.default('own'),
    [DEPLOYMENT_WEB_SHA_PARAM]: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .optional(),
  })
  .strict();
export type DeploymentQuery = z.infer<typeof deploymentQuerySchema>;

//   current           — the running build is the newest eligible on the instance's track
//   update_available  — a newer eligible build exists
//   divergent         — the running build is not on the track's line (rogo-admin says so)
//   unknown           — the snapshot cannot place the running build (a legacy or unknown image),
//                       or the api and web run different builds (`running.mixed`)
//   unavailable       — no comparison at all; `unavailableReason` says why
export const deploymentStatusSchema = z.enum([
  'current',
  'update_available',
  'divergent',
  'unknown',
  'unavailable',
]);
export type DeploymentStatus = z.infer<typeof deploymentStatusSchema>;

export const deploymentUnavailableReasonSchema = z.enum([
  // The api runs from a working tree (its DEPLOY_SHA is not a full SHA): no revision to compare.
  'working_tree',
  // No snapshot file: the admin has not written one for this instance (or never will, on a stack
  // it does not administer).
  'no_snapshot',
  // The file is there but cannot be read (permissions, a directory, too large).
  'unreadable_snapshot',
  // The file is not snapshot version 1.
  'malformed_snapshot',
  // The snapshot names another instance than this api is configured as.
  'instance_mismatch',
  // `written_at` is older than the staleness window (3× the admin's auto-deploy loop interval).
  'stale_snapshot',
]);
export type DeploymentUnavailableReason = z.infer<typeof deploymentUnavailableReasonSchema>;

// Which of this instance's servers runs a build: the api (the worker runs its image too) and web.
export const deploymentRunningPartSchema = z.enum(['api', 'web']);
export type DeploymentRunningPart = z.infer<typeof deploymentRunningPartSchema>;

// One deployable Rogo build: the api image (the worker runs it too) and the web image together.
export const deploymentImageRowSchema = z.object({
  // null only on a running row the snapshot has no build of (a legacy or unknown image).
  buildId: z.string().nullable(),
  sha: z.string(),
  shortSha: z.string(),
  // The source commit's subject; null when rogo-admin has none recorded.
  subject: z.string().nullable(),
  // The admin's short description of the build (an operator's override, else the subject's
  // headline); null when it has none, or wrote a snapshot from before it carried one.
  summary: z.string().nullable(),
  builtAt: z.iso.datetime({ offset: true }).nullable(),
  // First-parent position on develop; null when unknown.
  position: z.number().int().nullable(),
  // On the instance's release track.
  eligible: z.boolean(),
  latestEligible: z.boolean(),
  // This instance runs this build, api and web both (or the api, when the web did not report).
  // Never true while they differ (`running.mixed`): then `runningAs` says which side runs it.
  runningHere: z.boolean(),
  runningAs: z.array(deploymentRunningPartSchema),
  // Names of the instances running it, as the snapshot records them.
  instances: z.array(z.string()),
});
export type DeploymentImageRow = z.infer<typeof deploymentImageRowSchema>;

export const deploymentInfoSchema = z.object({
  instance: z.object({
    // Shown even with no snapshot.
    name: z.string(),
    // config: ROGO_INSTANCE_NAME; stack: ROGO_STACK (`rogo-local`), when no name is configured.
    nameSource: z.enum(['config', 'stack']),
    // From ROGO_INSTANCE_ID, else the snapshot's; null when neither has one.
    id: z.string().nullable(),
    // `local | develop | prod` today; null without a usable snapshot.
    role: z.string().nullable(),
    // `develop | main` today; null without a usable snapshot.
    track: z.string().nullable(),
  }),
  // The api runs from a working tree, not an immutable image: no image is claimed. A local whose
  // DEPLOY_SHA is a full revision is still a working tree, compared as that revision.
  workingTree: z.boolean(),
  running: z.object({
    // Full SHAs; null when that side is not running an identified build.
    apiSha: z.string().nullable(),
    webSha: z.string().nullable(),
    // The web passed its own identity with the request (`webSha`).
    webReported: z.boolean(),
    // The api and web report different builds: shown as two, never as one verified pair.
    mixed: z.boolean(),
    // The snapshot has a build of the running api SHA.
    known: z.boolean(),
  }),
  status: deploymentStatusSchema,
  // Set exactly when `status` is `unavailable`.
  unavailableReason: deploymentUnavailableReasonSchema.nullable(),
  // The newest eligible build the comparison is against; null without a comparison.
  target: deploymentImageRowSchema.nullable(),
  // The admin's last passed deploy of this instance, as the snapshot records it.
  lastDeploy: z
    .object({
      sha: z.string().nullable(),
      at: z.iso.datetime({ offset: true }).nullable(),
    })
    .nullable(),
  // Newest source revision first; this page of the selected tracks.
  images: z.array(deploymentImageRowSchema),
  // The builds this instance runs that are not on this page — kept visible, unknown images
  // (buildId null) included, whatever the page or the tracks filter.
  runningOffPage: z.array(deploymentImageRowSchema),
  page: z.object({
    number: z.number().int(),
    size: z.number().int(),
    // Rows in the selected tracks.
    total: z.number().int(),
    hasMore: z.boolean(),
  }),
  tracks: deploymentTracksSchema,
  // When rogo-admin computed the snapshot; null without a usable one.
  writtenAt: z.iso.datetime({ offset: true }).nullable(),
  // The snapshot is older than the staleness window: rows are shown, no comparison is claimed.
  stale: z.boolean(),
});
export type DeploymentInfo = z.infer<typeof deploymentInfoSchema>;
