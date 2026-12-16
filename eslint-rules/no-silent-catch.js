// `rogo/no-silent-catch` — a caught failure is never dropped without a trace
// (_plans/run-logging/run-logging-and-error-handling.md, 18.1; the logging contract's "Expected
// absence" and "Converting a catch" in _docs/observability-framework.md).
//
// A `catch` clause, a `.catch(handler)` and the rejection handler of `.then(ok, handler)` must do
// at least one of:
//   - log: a call to `<x>.trace|debug|info|warn|error|fatal(...)` or a `log<Level>(...)` wrapper;
//   - rethrow: a `throw` anywhere in the handler;
//   - name the error: return it, assign it, or pass it to a call — `onError?.(error)`,
//     `noteGitFailure(error, …)`, `absentOn(error, ['ENOENT'])`, `{ ok: false, error }` — any
//     use of the caught binding other than a bare test of it (`if (e instanceof X)`, `e.code ===`);
//   - call a named logging helper (LOGGING_HELPERS below) or `absentOn` / `isAbsence`.
// A handler that is not written inline (`.catch(gitFallback(…))`, `.catch(onError)`) is not
// looked into: it is a function the error is passed to.
//
// A probe whose fallback IS the answer (a URL or JSON parse, "outside an activity") may opt out
// with a comment that says why, inside the handler, on its first line or just above it:
//   } catch { // silent-catch-ok: not JSON — the text is read as markdown
// The reason is required; an opt-out without one is reported.

const LOG_METHOD = /^(trace|debug|info|warn|error|fatal)$/;
const LOG_WRAPPER = /^log(Trace|Debug|Info|Warn|Error|Fatal)$/;
// Helpers the run-logging areas added that log the failure they are handed (or build a handler
// that does), and the absence predicates of shared/core/domain/absent-on.ts.
const LOGGING_HELPERS = new Set([
  'absentOn',
  'isAbsence',
  'noteGitFailure',
  'gitFallback',
  'noteFsFailure',
  'fsFallback',
  'noteReadFailure',
  'nullOnReadFailure',
  'absentOrWarn',
  'logUnreadableFactSource',
  'noteSessionSaveFailure',
  'warnEvidenceNotRead',
]);
const OPT_OUT = /silent-catch-ok\b:?(.*)/;
const CATCH_HANDLER = '`.catch` handler';
const THEN_HANDLER = '`.then` rejection handler';

function calleeName(callee) {
  if (callee.type === 'Identifier') return callee.name;
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier'
  )
    return callee.property.name;
  return null;
}

function isLoggingCall(node) {
  const callee = node.callee.type === 'ChainExpression' ? node.callee.expression : node.callee;
  const name = calleeName(callee);
  if (name === null) return false;
  if (LOGGING_HELPERS.has(name) || LOG_WRAPPER.test(name)) return true;
  return callee.type === 'MemberExpression' && LOG_METHOD.test(name);
}

const SKIP_KEYS = new Set(['parent', 'loc', 'range', 'tokens', 'comments', 'typeAnnotation']);

function isNode(value) {
  return value !== null && typeof value === 'object' && typeof value.type === 'string';
}

function children(node) {
  const out = [];
  for (const [key, value] of Object.entries(node)) {
    if (SKIP_KEYS.has(key)) continue;
    if (Array.isArray(value)) out.push(...value.filter((item) => isNode(item)));
    else if (isNode(value)) out.push(value);
  }
  return out;
}

// Every identifier name the catch parameter binds (`e`, or `{ message }` destructured).
function bindingNames(param) {
  const names = new Set();
  const visit = (node) => {
    if (!node) return;
    switch (node.type) {
      case 'Identifier': {
        names.add(node.name);
        break;
      }
      case 'ObjectPattern': {
        for (const p of node.properties) visit(p.type === 'RestElement' ? p.argument : p.value);
        break;
      }
      case 'ArrayPattern': {
        for (const p of node.elements) visit(p);
        break;
      }
      case 'AssignmentPattern': {
        visit(node.left);
        break;
      }
      case 'RestElement': {
        visit(node.argument);
        break;
      }
      default: {
        break;
      }
    }
  };
  visit(param);
  return names;
}

function references(node, names) {
  if (!node || names.size === 0) return false;
  if (node.type === 'Identifier') return names.has(node.name);
  // `{ e: 1 }` and `x.e` are not uses of `e`.
  if (node.type === 'MemberExpression' && !node.computed) return references(node.object, names);
  if (node.type === 'Property' && !node.computed && !node.shorthand)
    return references(node.value, names);
  return children(node).some((child) => references(child, names));
}

// True when `node` itself hands the caught error on: as a call's argument, a returned, yielded or
// awaited value, or an assigned one. A bare test of it (`e instanceof X`, `e.code === …`) is not.
function carriesError(node, names) {
  switch (node.type) {
    case 'CallExpression':
    case 'NewExpression': {
      return node.arguments.some((arg) => references(arg, names));
    }
    case 'ReturnStatement':
    case 'YieldExpression':
    case 'AwaitExpression': {
      return references(node.argument, names);
    }
    case 'AssignmentExpression': {
      return references(node.right, names);
    }
    case 'VariableDeclarator': {
      return references(node.init, names);
    }
    default: {
      return false;
    }
  }
}

// True when the handler logs, rethrows, or carries the error on.
function handles(node, names) {
  if (!node) return false;
  if (node.type === 'ThrowStatement') return true;
  if (node.type === 'CallExpression' && isLoggingCall(node)) return true;
  if (carriesError(node, names)) return true;
  return children(node).some((child) => handles(child, names));
}

function handlerHandles(body, names) {
  // An arrow's expression body is its return value.
  if (body.type !== 'BlockStatement' && references(body, names)) return true;
  return handles(body, names);
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A catch logs, rethrows, carries the error on, or calls absentOn — never silent (run-logging 18.1).',
    },
    schema: [],
    messages: {
      silent:
        'A silent {{what}}: log at warn with `err` and keep the fallback, rethrow, pass the error on (`onError?.(error)`, a value naming it), or use `absentOn`/`isAbsence` for expected absence (`gitFallback` for git). A probe whose fallback is the answer says so: `// silent-catch-ok: <reason>` (_docs/observability-framework.md, "Logging a run and its failures").',
      noReason:
        '`silent-catch-ok` needs a reason after the colon: `// silent-catch-ok: <why the fallback is the answer>`.',
    },
  },
  create(context) {
    const source = context.sourceCode;

    // A `silent-catch-ok` comment inside the handler, on the line it starts on (`catch`, `.catch`,
    // the `.then` handler), or in the comment block just above that line.
    function optOut(handlerNode, anchorLine) {
      const all = source.getAllComments();
      const [start, end] = handlerNode.range;
      const near = all.filter(
        (comment) =>
          (comment.range[0] >= start && comment.range[1] <= end) ||
          comment.loc.start.line === anchorLine,
      );
      let line = anchorLine - 1;
      for (const comment of all.toReversed()) {
        if (comment.loc.end.line > line) continue;
        if (comment.loc.end.line < line) break;
        near.push(comment);
        line = comment.loc.start.line - 1;
      }
      for (const comment of near) {
        const match = OPT_OUT.exec(comment.value);
        if (!match) continue;
        return match[1].trim().length > 0 ? 'ok' : comment;
      }
      return null;
    }

    function check(reportNode, handlerNode, param, body, anchorLine, what) {
      const names = bindingNames(param);
      if (handlerHandles(body, names)) return;
      const opt = optOut(handlerNode, anchorLine);
      if (opt === 'ok') return;
      if (opt) {
        context.report({ loc: opt.loc, messageId: 'noReason' });
        return;
      }
      context.report({ node: reportNode, messageId: 'silent', data: { what } });
    }

    function checkHandler(call, handler, what) {
      if (handler.type !== 'ArrowFunctionExpression' && handler.type !== 'FunctionExpression')
        return;
      const property = call.callee.property;
      // `.catch` anchors on its own line; a `.then` rejection handler on the handler's line.
      const anchor = what === CATCH_HANDLER ? property : handler;
      check(property, handler, handler.params[0], handler.body, anchor.loc.start.line, what);
    }

    return {
      CatchClause(node) {
        check(node, node, node.param, node.body, node.loc.start.line, '`catch`');
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed) return;
        if (callee.property.type !== 'Identifier') return;
        if (callee.property.name === 'catch' && node.arguments[0])
          checkHandler(node, node.arguments[0], CATCH_HANDLER);
        else if (callee.property.name === 'then' && node.arguments[1])
          checkHandler(node, node.arguments[1], THEN_HANDLER);
      },
    };
  },
};

export default rule;
