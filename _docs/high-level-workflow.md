#   

```mermaid
flowchart TD
    START([Change Request created]) --> WT[Worktree + feature branch]

    subgraph DESIGN [Design]
        direction TB
        NA[Request Intake] --> DNA[Design Triage] --> SA[Solution Architect]
        SA --> DR{{Design Review L1}}
        DR -- reject --> SA
    end

    subgraph PLANNING [Planning]
        direction TB
        PNA[Planning Triage] --> RP[Release Planner]
        RP --> PR{{Plan Review L1}}
        PR -- reject --> RP
    end

    subgraph PHASE [Phase Workflow — once per phase]
        direction TB
        PP[Phase Planner] --> DEV[Developer]
        DEV --> CR1{{Code Review L1}}
        DEV --> LV{{Local Verification}}
        CR1 -- reject --> DEV
        LV -- fail --> DEV
        CR1 -- approve --> CI[Remote CI]
        LV -- pass --> CI
        CI --> COM[Phase Committer] --> PC[Phase Closer]
    end

    subgraph FINAL [Final checks]
        direction TB
        CRV[Final check — the repository's checks on the whole change]
        PD[Preview Deploy]
        IR{{Integration Review — try it, integrate?}}
        CRV -- pass --> PD --> IR
    end

    WT --> NA
    DR -- approve --> PNA
    PR -- approve --> PP
    PC -- next phase --> PP
    PC -- all phases done --> CRV
    CRV -- out of attempts --> BLOCK([Blocked — human notified])
    IR -- approve --> CC[CR Closer: merge, open PR, cleanup]
    IR -- reject --> DECLINE[CR Closer: push branch, no merge/PR]
    CC --> DONE([CR closed])
    DECLINE --> DONE

    DR -. 3 cycles exhausted .-> BLOCK
    PR -. 3 cycles exhausted .-> BLOCK
    CR1 -. 3 cycles exhausted .-> BLOCK
```

 .
