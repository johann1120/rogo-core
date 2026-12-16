// Published writes to a repository's canonical default-branch code map. Rendering a patch or
// updating a cache is insufficient: success means the refreshed published map contains it.
export interface FunctionalAreaDefinition {
  id: string;
  name: string;
  purpose: string;
  parent: string | null;
}
export interface FunctionalAreaPublicationInput {
  repositoryId: string;
  opId: string;
  by: string;
  kind: 'create' | 'amend';
  definition: FunctionalAreaDefinition;
}
export type FunctionalAreaPublicationResult =
  | { status: 'published'; revision: string; definition: FunctionalAreaDefinition }
  | { status: 'pending'; message: string };
export interface IFunctionalAreaPublication {
  publish(input: FunctionalAreaPublicationInput): Promise<FunctionalAreaPublicationResult>;
}
