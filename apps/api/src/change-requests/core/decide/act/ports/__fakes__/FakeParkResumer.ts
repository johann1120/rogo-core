// A resumer in memory: every resume it is asked to send, by whom; `refuse` makes the control
// service's checks refuse (nothing sent), `fail` makes the signal itself fail.

import type { IParkResumer, ResumeSent } from '../ParkResumer.port.js';

export class FakeParkResumer implements IParkResumer {
  readonly sent: { changeRequestId: string; by: string }[] = [];
  refuse: string | null = null;
  fail: Error | null = null;

  resume(changeRequestId: string, by: string): Promise<ResumeSent> {
    if (this.fail !== null) return Promise.reject(this.fail);
    if (this.refuse !== null) return Promise.resolve({ sent: false, refused: this.refuse });
    this.sent.push({ changeRequestId, by });
    return Promise.resolve({ sent: true });
  }
}
