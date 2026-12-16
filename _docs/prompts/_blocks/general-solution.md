## Solve the general case

Write the implementation the requirement describes, not the one that makes the
test pass.

- No special-casing on the test's own inputs, no hardcoded expected values, no
  branch that exists only because a fixture takes it. A test is a sample of the
  behaviour, never its definition.
- If a test seems to demand a special case, the test and the requirement
  disagree. Say which you think is wrong in your submission rather than encoding
  the disagreement in a branch.
- The implementation should hold for inputs no test covers. If you cannot say
  what it does for those, it is not finished.

<!-- Source: claude-prompting-best-practices § "Avoid focusing on passing tests and hardcoding" -->
