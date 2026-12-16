// In-memory ICoChangeIndex. Tests state the partners they want to see; no
// git, no repo, no history to arrange.

import type {
  CoChangePartner,
  CoChangeReport,
  ICoChangeIndex,
} from '../../../../governance/core/ports/CoChangeIndex.port.js';

export class FakeCoChangeIndex implements ICoChangeIndex {
  private partners_: CoChangePartner[] = [];
  private commitsScanned_ = 0;

  set(partners: CoChangePartner[], commitsScanned = partners.length): void {
    this.partners_ = partners;
    this.commitsScanned_ = commitsScanned;
  }

  clear(): void {
    this.partners_ = [];
    this.commitsScanned_ = 0;
  }

  partners(_worktreePath: string, _paths: string[]): Promise<CoChangeReport> {
    return Promise.resolve({ partners: this.partners_, commitsScanned: this.commitsScanned_ });
  }
}
