import { FakeOverlapSourceReader } from '../../src/dispatch/core/ports/__fakes__/FakeOverlapSourceReader.js';
import { overlapSnapshotFixture } from '../_helpers/overlap-snapshot.js';
import { overlapSourcesContract } from './OverlapSources.contract.js';

overlapSourcesContract('fake', async () => {
  const reader = new FakeOverlapSourceReader();
  const { capture } = overlapSnapshotFixture();
  const crId = capture.identity.changeRequestId;
  await reader.set(crId, capture, 'original brief');
  return {
    reader,
    crId,
    changeBrief: (brief) =>
      reader.set(crId, overlapSnapshotFixture(crId, undefined, brief).capture, brief),
  };
});
