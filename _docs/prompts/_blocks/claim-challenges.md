## Claims and their verdicts

- **What exists is decided once.** The designer states what the existing code,
  configuration and docs do as claims (`claim:k1`, …), and one verifier checked each before you
  were started: under **Obligations you attest**, every claim is listed with its verdict and the
  places it rests on. Read it; do not re-derive it. A `holds` claim stands — an answer citing it
  rests on what the verifier found, and you confirm or dispute the answer, not the claim.
- **A claim you hold is false: challenge it.** Add a `claimChallenges` entry —
  `{ activityType, claimId, locators, toHold }`: the producer and the claim's id as listed, the
  `path:line` places in the repository that show it does not hold (places only, no argument), and
  what it would have to say to hold — then dispute the obligation resting on it. The same
  verifier reads your places and answers again, and its answer stands: if it finds the claim does
  not hold, your dispute stands and the designer is told; if it finds it holds, you are told so,
  and you drop the challenge and the dispute resting on the claim.
- **A dispute of an obligation whose answer rests on a `holds` claim, with no challenge naming
  that claim, is refused.** A `refuted` or `undeterminable` claim needs no challenge: the designer
  was told, and you dispute what rests on it as on any answer.
