// The limits one run's commands are held to (_plans/early-lint-and-lint-limits.md 1.2–1.3): the
// install's, the lint command's, every other command's, and a required script's when it declares
// none. In milliseconds. Resolved by `verification-policy.ts` (`verificationLimitsOf`), carried
// on `VerifyOptions.limits` and applied by the runner (`commandTimeoutMs`).
export interface VerificationLimits {
  readonly installMs: number;
  readonly lintMs: number;
  readonly commandMs: number;
  readonly requiredScriptMs: number;
}
