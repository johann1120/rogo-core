## The work item: E-9 — Refunds

### Goal

A customer can be refunded, and the admin sees every refund.

### Out of scope

Partial refunds.

### Done when

- **DW1** An invoice can be refunded in full.
- **DW2** The admin lists every refund.
- **DW3** A refunded invoice cannot be refunded again.

### Settled by its form

- Initiative: I-2 Payments

Reported by jo@ledgerly.example.

## Its repositories

### ledgerly

Checked out read-only at `000000000000` in `/checkouts/ledgerly`.
Its repository id, a change request's `repositoryId` when it lands here: `11111111-1111-4111-8111-111111111111`.
The work item targets: `invoicing` (primary).

Its functional areas (an indented one is part of the one above it):
- `invoicing` — Invoices and their lines

### ledgerly-admin

Checked out read-only at `000000000000` in `/checkouts/ledgerly-admin`.
Its repository id, a change request's `repositoryId` when it lands here: `22222222-2222-4222-8222-222222222222`.
The work item targets: `admin-reports`.

Its functional areas (an indented one is part of the one above it):
- `admin-reports` — Reports

## The Epic’s plan as it stands

Propose a new version of it: keep what still holds, change what the work now needs.

```json
{
  "waves": [
    {
      "changeRequests": [
        "e0000000-0000-4000-8000-000000000001"
      ],
      "why": "The ledger records refunds first."
    },
    {
      "changeRequests": [
        "e0000000-0000-4000-8000-000000000002"
      ],
      "why": "The admin lists what C1 records."
    }
  ],
  "goals": [
    "A customer can be refunded in full.",
    "The admin sees every refund."
  ],
  "nonGoals": [
    "Partial refunds."
  ],
  "entities": [
    {
      "key": "N1",
      "name": "Refund",
      "meaning": "Money returned against one paid invoice.",
      "lifecycle": "Requested, then settled or failed; never reopened.",
      "owner": "K1"
    }
  ],
  "contracts": [
    {
      "key": "T1",
      "between": [
        "K1",
        "K2"
      ],
      "what": "The ledger tells the admin each refund: its invoice, amount and state.",
      "honouredBy": [
        "e0000000-0000-4000-8000-000000000001",
        "e0000000-0000-4000-8000-000000000002"
      ]
    }
  ],
  "designDecisions": [
    {
      "key": "ED1",
      "decision": "Where refunds are recorded",
      "chosen": "In the ledger, beside the invoice",
      "alternatives": [
        {
          "option": "A refunds service of its own",
          "whyNot": "One more store for one record."
        }
      ],
      "concerns": [
        "e0000000-0000-4000-8000-000000000001",
        "e0000000-0000-4000-8000-000000000002"
      ]
    },
    {
      "key": "ED2",
      "decision": "How the admin learns of a refund",
      "chosen": "It reads the ledger",
      "alternatives": [
        {
          "option": "An event per refund",
          "whyNot": "Nothing else listens."
        }
      ],
      "concerns": [
        "e0000000-0000-4000-8000-000000000002"
      ]
    }
  ],
  "quality": {
    "security": [
      "Only the account owner can ask for a refund."
    ],
    "operations": [
      "A failed refund is visible in the admin."
    ],
    "cost": [
      "Nothing changes for cost."
    ]
  },
  "risks": [
    {
      "risk": "A refund is paid twice.",
      "mitigation": "A refunded invoice refuses a second refund."
    }
  ],
  "rollout": [
    "The ledger lands first; the admin list after it."
  ],
  "components": [
    {
      "key": "K1",
      "name": "Ledger",
      "role": "Records invoices, payments and now refunds.",
      "repositoryId": "11111111-1111-4111-8111-111111111111",
      "functionalAreaId": "invoicing",
      "change": "changed",
      "implementedBy": [
        "e0000000-0000-4000-8000-000000000001"
      ]
    },
    {
      "key": "K2",
      "name": "Admin reports",
      "role": "Lists what happened for the admin.",
      "repositoryId": "22222222-2222-4222-8222-222222222222",
      "change": "changed",
      "implementedBy": [
        "e0000000-0000-4000-8000-000000000002"
      ]
    },
    {
      "key": "K3",
      "name": "Refund button",
      "role": "Where a customer asks for a refund.",
      "repositoryId": "11111111-1111-4111-8111-111111111111",
      "change": "new",
      "implementedBy": [
        "e0000000-0000-4000-8000-000000000001"
      ]
    }
  ],
  "relations": [
    {
      "from": "K3",
      "to": "K1",
      "what": "Asks the ledger for a refund."
    },
    {
      "from": "K2",
      "to": "K1",
      "what": "Reads the refunds."
    }
  ]
}
```

## Why the plan is reworked

Refunds go back to the card, not to a credit note.

## Its change requests

Carry each that goes on in changeRequests with existing (keep, or restate a draft); drop a draft in rework.drop; say what changes for a running one in rework.affected.

### ledgerly CR-3 "Refund an invoice" — running (implementation), id e0000000-0000-4000-8000-000000000001

Refund an invoice in full.

#### _rogo/changes/CR-3/design/design.md

Credit notes.

### ledgerly-admin CR-4 "List the refunds" — draft (draft), id e0000000-0000-4000-8000-000000000002

The admin lists every refund.

## What landed since the plan was written

- ledgerly: 1 commit(s)
  - aaaaaaaaaaaa "Card refunds" — invoicing
- ledgerly-admin: could not be read (no checkout)

## The customer's other repositories

Not checked out. The change request goes in one of the work item's own repositories; what one of these would need goes in its scope.out.
- ledgerly-mobile

Read the work item and the code, post your first draft with `update_proposal`, then ask the product owner only what you truly cannot settle yourself — often nothing.