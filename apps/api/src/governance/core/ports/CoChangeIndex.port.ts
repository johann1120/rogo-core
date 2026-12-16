// What actually changes alongside the code a design touches (design-stage
// req §34) — mined from git history rather than reasoned about.
//
// A port because the mining is git, and because the answer must be fakeable:
// every test states the partners it wants rather than shelling out to a repo.
//
// Deliberately ADVISORY. Co-change is a heuristic with real false positives,
// and a gate that DENIED on it would teach the model to pad its component
// list with files it never thought about — the citation-shaped-object failure
// req §5 exists to kill. So the report is rendered for a human and handed to
// the critic to judge; it never rejects a submit.

export interface CoChangePartner {
  path: string;
  // How many commits in the window changed this file alongside the query set.
  count: number;
  lastSha: string;
}

export interface CoChangeReport {
  partners: CoChangePartner[];
  // Commits actually examined — a shallow clone yields few, and a reader
  // deserves to know the sample was thin rather than the history clean.
  commitsScanned: number;
}

export interface ICoChangeIndex {
  partners(worktreePath: string, paths: string[]): Promise<CoChangeReport>;
}

let _impl: ICoChangeIndex | undefined;

export function registerCoChangeIndex(impl: ICoChangeIndex): void {
  _impl = impl;
}

export function getCoChangeIndex(): ICoChangeIndex {
  if (!_impl) {
    throw new Error('ICoChangeIndex not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetCoChangeIndex(): void {
  _impl = undefined;
}
