// The functional areas a work item may name: those of the code maps of
// the given repositories (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 1). A thin read over Rogo's functional area store; the work items feature
// never compiles a code map or reads git.

export interface CatalogFunctionalArea {
  repositoryId: string;
  functionalAreaId: string;
  name: string;
  purpose: string;
  parent: string | null;
  depth: number;
  crossCutting: boolean;
  // Ids it was known by: a work item may still name it by one, which is not a
  // problem (_plans/functional-areas/functional-area-hierarchy.md, step 2.4).
  formerly: string[];
  refreshedAt: Date;
}

export interface FunctionalAreaCatalogPage {
  areas: CatalogFunctionalArea[];
  // Repositories that commit no code map, so offer no functional areas.
  withoutCodeMap: string[];
}

export interface IFunctionalAreaCatalog {
  functionalAreas(repositoryIds: readonly string[]): Promise<FunctionalAreaCatalogPage>;
}

let _impl: IFunctionalAreaCatalog | undefined;

export function registerFunctionalAreaCatalog(impl: IFunctionalAreaCatalog): void {
  _impl = impl;
}

export function getFunctionalAreaCatalog(): IFunctionalAreaCatalog {
  if (!_impl) {
    throw new Error('IFunctionalAreaCatalog not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetFunctionalAreaCatalog(): void {
  _impl = undefined;
}
