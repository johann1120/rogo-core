import { FakeSiteMessageLedger } from '../../src/agent-execution/core/ports/__fakes__/FakeSiteMessageLedger.js';
import { describeSiteMessageLedger } from './SiteMessageLedger.contract.js';

describeSiteMessageLedger('FakeSiteMessageLedger', () => ({
  ledger: new FakeSiteMessageLedger(),
}));
