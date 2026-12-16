const STRUCTURAL = new Set(['properties', 'required']);
const PARTS = ['query', 'body', 'reply'];

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function asMap(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? new Map(Object.entries(value))
    : null;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function compareLists(recorded, current, at, problems) {
  if (recorded.length !== current.length) {
    problems.push(`${at}: changed`);
    return;
  }
  for (const [index, entry] of recorded.entries())
    compareSchema(entry, current.at(index), `${at}[${String(index)}]`, problems);
}

function compareProperties(was, now, at, problems) {
  const wasProperties = asMap(was.get('properties')) ?? new Map();
  const nowProperties = asMap(now.get('properties')) ?? new Map();
  const wasRequired = new Set(listOf(was.get('required')));
  const nowRequired = new Set(listOf(now.get('required')));
  for (const [name, schema] of wasProperties) {
    if (!nowProperties.has(name)) {
      problems.push(`${at}.${name}: removed`);
      continue;
    }
    if (wasRequired.has(name) !== nowRequired.has(name))
      problems.push(`${at}.${name}: changed between required and optional`);
    compareSchema(schema, nowProperties.get(name), `${at}.${name}`, problems);
  }
  for (const name of nowProperties.keys()) {
    if (!wasProperties.has(name) && nowRequired.has(name))
      problems.push(`${at}.${name}: new required field`);
  }
}

function compareKeywords(was, now, at, problems) {
  for (const key of now.keys()) {
    if (!was.has(key) && !STRUCTURAL.has(key)) problems.push(`${at}.${key}: changed`);
  }
  for (const [key, value] of was) {
    if (STRUCTURAL.has(key)) continue;
    if (now.has(key)) compareSchema(value, now.get(key), `${at}.${key}`, problems);
    else problems.push(`${at}.${key}: changed`);
  }
}

export function compareSchema(recorded, current, at, problems) {
  const was = asMap(recorded);
  const now = asMap(current);
  if (was && now) {
    compareKeywords(was, now, at, problems);
    compareProperties(was, now, at, problems);
    return;
  }
  if (Array.isArray(recorded) && Array.isArray(current)) {
    compareLists(recorded, current, at, problems);
    return;
  }
  if (!same(recorded, current)) problems.push(`${at}: changed`);
}

function absent(value) {
  return value === undefined || value === null;
}

function comparePart(part, was, now, at, problems) {
  if (absent(was) && absent(now)) return;
  if (absent(was)) {
    if (part === 'reply') problems.push(`${at}: changed`);
    else
      for (const field of listOf(asMap(now)?.get('required')))
        problems.push(`${at}.${field}: new required field`);
    return;
  }
  if (absent(now)) problems.push(`${at}: removed`);
  else compareSchema(was, now, at, problems);
}

function compareRoute(name, was, now, problems) {
  if (!now) {
    problems.push(`${name}: route removed`);
    return;
  }
  if (was.get('method') !== now.get('method') || was.get('path') !== now.get('path'))
    problems.push(`${name}: method or path changed`);
  for (const part of PARTS)
    comparePart(part, was.get(part), now.get(part), `${name}.${part}`, problems);
}

export function compareContracts(recorded, current) {
  const problems = [];
  const nowRoutes = asMap(asMap(current)?.get('routes')) ?? new Map();
  for (const [name, route] of asMap(asMap(recorded)?.get('routes')) ?? new Map())
    compareRoute(name, asMap(route) ?? new Map(), asMap(nowRoutes.get(name)), problems);
  const nowEvents = asMap(asMap(current)?.get('events')) ?? new Map();
  for (const [name, schema] of asMap(asMap(recorded)?.get('events')) ?? new Map()) {
    if (nowEvents.has(name)) compareSchema(schema, nowEvents.get(name), `event ${name}`, problems);
    else problems.push(`${name}: event removed`);
  }
  return problems;
}
