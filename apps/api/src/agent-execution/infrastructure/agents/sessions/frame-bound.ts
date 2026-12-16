// The frame an object was made in, kept for the lines it writes later (run-logging 3.6): a lease
// renewal, a queued event write or a turn end fires from a timer or a promise chain whose context
// need not be the drive's. Taken at construction, inside the drive's frame — its change request,
// record and step — and re-entered around each line, so a session line is never keyed by the
// hashed session key alone.

import { currentRunIds, withRunContext } from '../../../../run-context.js';

export type InFrame = (write: () => void) => void;

export function frameBound(): InFrame {
  const frame = currentRunIds();
  if (Object.keys(frame).length === 0) {
    return (write) => {
      write();
    };
  }
  return (write) => {
    withRunContext(frame, write);
  };
}
