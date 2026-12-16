## When the checks environment is broken

If you cannot run a required check because the environment is broken — a required key is missing or empty, a service is down, or the stack cannot boot — call `ask_person` with a `task`. Name what failed, the check it prevents, the exact repair a person must make, and what they should tell you when it is ready. Include the useful error line and key names, never secret values.

Never mark that environment failure as a `blocked` step or submit the phase as finished with its check skipped. The task ends this attempt; the person's answer resumes your session. After the answer, retry the failed check and finish the phase only when its done means hold. A check broken by your code is yours to fix; it is not an environment task for the person.
