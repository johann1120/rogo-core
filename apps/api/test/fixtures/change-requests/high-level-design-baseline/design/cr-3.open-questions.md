# Open questions — CR-3 Record a payment against an invoice

## Open questions

- Is a payment against an invoice whose balance is already 0 best answered 400 (amount exceeds the remaining balance of 0) as designed, or 409 because the invoice state forbids it?
  - owner: requester · about R2
- R4 names four scenarios; this design adds the auth rule's 401 case plus the rounding, format and persistence cases the decisions oblige. Should any of those extras be dropped?
  - owner: requester · about R4
- Should a paid invoice with a remaining balance still count as outstanding on the dashboard? This design leaves isOutstanding() alone, so it does not — see the paid-invoice-hides-remaining-balance risk.
  - owner: requester · about R3
