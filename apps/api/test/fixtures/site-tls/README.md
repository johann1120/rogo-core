# Test certificates for the site listener

Self-signed, for `site-listener.int.spec.ts` only; valid 100 years, trusted by nothing.

- `ca.crt` signs `server`, `site-a` and `site-b`; its key was discarded.
- `rogue.crt` is signed by another authority, whose certificate and key were discarded.
