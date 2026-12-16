import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import * as api from '../dist/index.js';
import { compareContracts } from './compare.mjs';

const RECORDED = new URL('recorded.json', import.meta.url);

function say(stream, line) {
  stream.write(`${line}\n`);
}

function json(schema, io) {
  return schema === undefined || schema === null ? schema : z.toJSONSchema(schema, { io });
}

function routeContract(route) {
  return {
    method: route.method,
    path: route.path,
    ...(route.query && { query: json(route.query, 'input') }),
    ...(route.body && { body: json(route.body, 'input') }),
    reply: route.reply === null ? null : json(route.reply, 'output'),
  };
}

function contract() {
  const routes = Object.fromEntries(
    Object.entries(api.SITE_ROUTES).map(([name, route]) => [name, routeContract(route)]),
  );
  const events = Object.fromEntries(
    Object.entries(api.SITE_EVENTS ?? {}).map(([name, schema]) => [name, json(schema, 'output')]),
  );
  return { routes, events: { ...events, error: json(api.siteErrorSchema, 'output') } };
}

function record(current) {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the recorded copy beside this script.
  writeFileSync(RECORDED, `${JSON.stringify(current, null, 2)}\n`);
  say(
    process.stdout,
    `site-api compat — recorded ${String(Object.keys(current.routes).length)} routes`,
  );
}

function check(current) {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the recorded copy beside this script.
  if (!existsSync(RECORDED)) {
    say(
      process.stderr,
      'site-api compat — no recorded copy; run pnpm --filter @rogo/site-api compat:record',
    );
    return 1;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the recorded copy beside this script.
  const recorded = JSON.parse(readFileSync(RECORDED, 'utf8'));
  const problems = compareContracts(recorded, current);
  if (problems.length > 0) {
    say(process.stderr, 'site-api compat — breaking change against compat/recorded.json:');
    for (const problem of problems) say(process.stderr, `  ${problem}`);
    return 1;
  }
  const count = String(Object.keys(recorded.routes).length);
  say(process.stdout, `site-api compat — ${count} recorded routes still served as recorded`);
  return 0;
}

const current = contract();
if (process.argv.includes('--record')) record(current);
else process.exitCode = check(current);
