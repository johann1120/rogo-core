// The lines of a detailed design: a file by its path, an artifact by its kind and name — what the
// gate's component rules and the registered area checks (`checks/`) each read the same way.
//
// Pure.

import type { SubmitDetailedDesignInput } from './schema.js';

/** What a line is read off: the detail's files and other artifacts. */
export type DetailLines = Pick<SubmitDetailedDesignInput, 'files' | 'otherArtifacts'>;

export interface Line {
  label: string;
  components: readonly string[];
  areas: readonly string[] | undefined;
}

export function linesOf(payload: DetailLines): Line[] {
  return [
    ...payload.files.map((file) => ({
      label: file.path,
      components: file.components,
      areas: file.areas,
    })),
    ...payload.otherArtifacts.map((artifact) => ({
      label: artifactLabel(artifact),
      components: artifact.components,
      areas: artifact.areas,
    })),
  ];
}

/** How an artifact is named: `<kind> <name>`, the identity `dd_artifact_duplicate` keys on. */
export function artifactLabel(artifact: { kind: string; name: string }): string {
  return `${artifact.kind} ${artifact.name}`;
}
