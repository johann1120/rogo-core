// The boot check between what a harness declares and what its ACP launch profile does
// (_plans/mvp-rework/01-session-resume.md, Decision 6): `HarnessCapabilities.resumes` is what
// core and Temporal read before passing a resume, and the profile's `resume` is what the client
// sends. They must agree, or a caller would pass a resume the client refuses
// (`AcpClient.resumeSession` on `'none'`), or never pass one the harness could take. The
// composition root runs this for every ACP harness it registers and stops the boot on a mismatch.

import type { HarnessCapabilities } from '../../../../core/domain/execution-profile.js';

import type { LaunchProfile } from './launch-profile.js';

export function assertResumeDeclared(
  caps: Pick<HarnessCapabilities, 'id' | 'resumes'>,
  profile: Pick<LaunchProfile, 'id' | 'resume'>,
): void {
  const profileResumes = profile.resume !== 'none';
  if (caps.resumes === profileResumes) return;
  throw new Error(
    `harness '${caps.id}' declares resumes: ${String(caps.resumes)} in execution-profile.ts, but its launch profile '${profile.id}' has resume: '${profile.resume}' — make them agree`,
  );
}
