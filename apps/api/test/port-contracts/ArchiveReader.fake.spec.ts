import {
  FakeArchiveReader,
  fakeArchive,
} from '../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import { describeArchiveReaderContract } from './ArchiveReader.contract.js';

describeArchiveReaderContract('FakeArchiveReader', {
  reader: new FakeArchiveReader(),
  zip: (entries) => Promise.resolve(fakeArchive(entries)),
});
