// `rogo/no-silent-catch` (no-silent-catch.js; run-logging 18.1): a catch clause, a `.catch` handler
// or a `.then` rejection handler logs, rethrows, carries the error on or calls `absentOn` /
// `isAbsence`; a probe opts out with `// silent-catch-ok: <reason>`. The rule is syntax-only, so the
// cases are plain JavaScript under ESLint's default parser. Run by `pnpm test:eslint-rules`
// (`node --test eslint-rules/`), a `pnpm check` stage.

import { describe, it } from 'node:test';

import { RuleTester } from 'eslint';

import rule from './no-silent-catch.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// `globalReturn`: a case may `return` from its catch without a function around it.
const tester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'script',
    parserOptions: { ecmaFeatures: { globalReturn: true } },
  },
});

const silent = (what) => ({ messageId: 'silent', data: { what } });
const CATCH = silent('`catch`');
const CATCH_HANDLER = silent('`.catch` handler');
const THEN_HANDLER = silent('`.then` rejection handler');

tester.run('no-silent-catch', rule, {
  valid: [
    // Logs: a logger method, a log<Level> wrapper, a named helper.
    'try { f(); } catch (error) { log.warn({ err: error }, "x.failed"); }',
    'try { f(); } catch { this.options.logger.debug({}, "x.absent"); }',
    'try { f(); } catch (e) { logWarn("x", e); }',
    'p.catch((error) => { getLogger().error({ err: error }, "x.failed"); return null; });',
    'p.catch(() => wf.log.info("x.skipped"));',
    'try { f(); } catch { noteFsFailure(new Error("x"), { op: "y" }); }',
    // Rethrows.
    'try { f(); } catch (e) { if (e.code === "ENOENT") return null; throw e; }',
    'try { f(); } catch { throw new Error("wrapped"); }',
    // Carries the error on: returned, assigned, passed to a call.
    'p.catch((error) => ({ ok: false, error }));',
    'function g() { try { f(); } catch (e) { return { refused: e.message }; } }',
    'let failure; try { f(); } catch (e) { failure = e; }',
    'try { f(); } catch (e) { const why = String(e); use(why); }',
    'try { f(); } catch (error) { onError?.(error); }',
    'try { f(); } catch (error) { reject(error); }',
    'p.then((v) => v, (error) => fail(error));',
    // Expected absence.
    'readFile(p).catch((error) => absentOn(error, ["ENOENT"]));',
    'try { f(); } catch (error) { if (!isAbsence(error)) report(); return null; }',
    // A handler not written inline is a function the error is passed to.
    'p.catch(gitFallback("", { op: "x" }));',
    'p.catch(onError);',
    'p.then(ok, onError);',
    // An opt-out with a reason: inside, on the catch's line, or just above it.
    'try { JSON.parse(s); } catch { // silent-catch-ok: not JSON — read as text\n return s; }',
    'try { JSON.parse(s); } catch {\n  // silent-catch-ok: not JSON — read as text\n  return s;\n}',
    'const v = p\n  // silent-catch-ok: the caller awaits `p` and sees its failure\n  .catch(() => null);',
    '// silent-catch-ok: the caller awaits `p`\n// and sees its failure there\nview.catch(() => evict());',
    'const tail = next.then(\n  () => null,\n  // silent-catch-ok: the caller sees the failure through `next`\n  () => null,\n);',
    // Not a promise's catch: `.catch` with no handler, and `.then` with one argument.
    'p.then((v) => v);',
  ],
  invalid: [
    { code: 'try { f(); } catch {}', errors: [CATCH] },
    { code: 'try { f(); } catch (e) {}', errors: [CATCH] },
    { code: 'try { f(); } catch (e) { return null; }', errors: [CATCH] },
    { code: 'try { f(); } catch { /* best effort */ }', errors: [CATCH] },
    // A test of the error is not carrying it on.
    { code: 'try { f(); } catch (e) { if (e.code === "ENOENT") return null; }', errors: [CATCH] },
    { code: 'try { f(); } catch (e) { if (e instanceof X) return false; }', errors: [CATCH] },
    { code: 'p.catch(() => null);', errors: [CATCH_HANDLER] },
    { code: 'p.catch(() => undefined);', errors: [CATCH_HANDLER] },
    { code: 'p.catch(() => false);', errors: [CATCH_HANDLER] },
    { code: 'p.catch(() => []);', errors: [CATCH_HANDLER] },
    { code: "p.catch(() => '');", errors: [CATCH_HANDLER] },
    { code: 'p.catch(() => {});', errors: [CATCH_HANDLER] },
    { code: 'p.catch(function () { return null; });', errors: [CATCH_HANDLER] },
    { code: 'p.then(() => true, () => false);', errors: [THEN_HANDLER] },
    // A logger-shaped call that is not a member (`warn(...)` alone) is not a log.
    { code: 'try { f(); } catch { warn("x"); }', errors: [CATCH] },
    // A key named like the binding is not a use of it.
    { code: 'try { f(); } catch (e) { return { e: 1 }; }', errors: [CATCH] },
    // An opt-out needs its reason, and must be near the handler.
    {
      code: 'try { f(); } catch { // silent-catch-ok\n return null; }',
      errors: [{ messageId: 'noReason' }],
    },
    {
      code: 'try { f(); } catch { // silent-catch-ok:   \n return null; }',
      errors: [{ messageId: 'noReason' }],
    },
    {
      code: '// silent-catch-ok: too far away\n\nfunction g() {\n  try { f(); } catch { return null; }\n}',
      errors: [CATCH],
    },
  ],
});
