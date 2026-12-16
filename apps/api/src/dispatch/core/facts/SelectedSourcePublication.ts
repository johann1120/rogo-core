import type { ICodeMapRevisionReader } from '../ports/CodeMapRevisionReader.port.js';
import type { OverlapIdentity } from '../ports/OverlapScoreStore.port.js';
import type {
  IOverlapSourcePublication,
  OverlapSourceCapture,
} from '../ports/OverlapSources.port.js';
import { selectedSourceIdentity } from './selected-source-identity.js';

// Every assessment publishes only while its canonical sources and map remain locked/current.
export class SelectedSourcePublication {
  constructor(
    private readonly sources: IOverlapSourcePublication,
    private readonly maps: ICodeMapRevisionReader,
  ) {}
  async publish(
    repositoryId: string,
    codeMapVersion: string,
    selected: readonly OverlapIdentity[],
    write: (transaction?: unknown) => Promise<boolean>,
  ): Promise<boolean> {
    const identities = selected.map((identity) => selectedSourceIdentity(identity));
    if (identities.length === 0 || identities.includes(null)) return false;
    let written = false;
    const current = await this.sources.publishPairIfCurrent(
      identities as OverlapSourceCapture['identity'][],
      async (transaction) => {
        const map = await this.maps.current(repositoryId, transaction);
        if (map?.version !== codeMapVersion) return;
        written = await write(transaction);
      },
    );
    return current && written;
  }
}
