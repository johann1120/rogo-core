// The Loki log source (_plans/cr-retro/run-analysis-service.md, 4.3): a query Loki accepts, warn
// and error lines only, in order, and never a throw.

import { describe, expect, it } from 'vitest';

import { LokiRunLogSource } from '../../../src/run-insights/infrastructure/observability/run-record/LokiRunLogSource.js';

const CR = '0b5c2f6e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';
const QUERY = {
  changeRequestId: CR,
  correlationIds: ['corr-1', 'a.b'],
  from: new Date('2026-10-04T00:00:00.000Z'),
  to: new Date('2026-10-04T01:00:00.000Z'),
  limit: 2000,
};

// The LogQL level matcher (6.2): pino's names and numbers, zap's (the Temporal server's) names.
const LEVELS = 'warn|error|fatal|dpanic|panic|40|50|60';

describe('LokiRunLogSource', () => {
  it('asks within Loki’s entry cap and returns what it answers, oldest first', async () => {
    const asked: URL[] = [];
    const source = new LokiRunLogSource({
      url: 'https://loki.test',
      fetch: (input) => {
        asked.push(new URL(input instanceof Request ? input.url : input));
        return Promise.resolve(
          Response.json({
            data: {
              result: [
                {
                  values: [
                    ['3', '{"level":"error","msg":"c"}'],
                    ['1', '{"level":"warn","msg":"a"}'],
                  ],
                },
                {
                  values: [['2', '{"level":40,"msg":"b"}']],
                },
              ],
            },
          }),
        );
      },
    });
    const logs = await source.warnAndErrorLines(QUERY);
    expect(logs).toEqual({
      available: true,
      lines: [
        '{"level":"warn","msg":"a"}',
        '{"level":40,"msg":"b"}',
        '{"level":"error","msg":"c"}',
      ],
      truncated: false,
    });
    expect(Number(asked[0]?.searchParams.get('limit'))).toBeLessThanOrEqual(5000);
    expect(asked[0]?.searchParams.get('query')).toBe(
      `{stack="rogo", level=~"${LEVELS}"} |~ \`${CR}|corr-1|a\\.b\``,
    );
  });

  it('says why when Loki is not there', async () => {
    expect(await new LokiRunLogSource({ url: undefined }).warnAndErrorLines(QUERY)).toEqual({
      available: false,
      reason: 'LOKI_URL is not set',
    });
    const refusing = new LokiRunLogSource({
      url: 'https://loki.test',
      fetch: () => Promise.resolve(new Response('no', { status: 400, statusText: 'Bad Request' })),
    });
    expect(await refusing.warnAndErrorLines(QUERY)).toEqual({
      available: false,
      reason: 'Loki answered 400 Bad Request',
    });
  });
});

// Baseline (_plans/failure-logging-and-diagnosis.md, 0.2): the LogQL, the query parameters, which
// lines survive and the early return, as Phase 6.1/6.2 changed them on purpose (6.1: the CR id /
// workflow id alternative and no early return on an empty correlation-id list; 6.2: the level
// filter in LogQL, one line past the limit). Cases these steps did not touch are unchanged.
// A Loki that answers `body` and records every URL it was asked.
function recording(body: unknown) {
  const asked: URL[] = [];
  const source = new LokiRunLogSource({
    url: 'https://loki.test',
    fetch: (input) => {
      asked.push(new URL(input instanceof Request ? input.url : input));
      return Promise.resolve(Response.json(body));
    },
  });
  return { asked, source };
}

describe('LokiRunLogSource, baseline', () => {
  // 6.1: was "Loki is never asked"; the CR id alone is a query now.
  it('no correlation ids: Loki is asked for the CR id and its workflow id', async () => {
    const { asked, source } = recording({ data: { result: [] } });
    expect(
      await source.warnAndErrorLines({ ...QUERY, workflowId: `cr-${CR}`, correlationIds: [] }),
    ).toEqual({ available: true, lines: [], truncated: false });
    expect(asked[0]?.searchParams.get('query')).toBe(
      `{stack="rogo", level=~"${LEVELS}"} |~ \`${CR}|cr-${CR}\``,
    );
  });

  it('nothing to match at all: Loki is never asked, and the answer is an empty, available read', async () => {
    const { asked, source } = recording({});
    expect(
      await source.warnAndErrorLines({ ...QUERY, changeRequestId: '', correlationIds: [] }),
    ).toEqual({ available: true, lines: [], truncated: false });
    expect(asked).toEqual([]);
  });

  // 6.1 / 6.2: was a label match on correlationId only, limit×5 and every level.
  it('the whole query: the path, the level in LogQL, the ids as a line filter, ns times, limit+1, FORWARD', async () => {
    const { asked, source } = recording({ data: { result: [] } });
    await source.warnAndErrorLines({
      ...QUERY,
      workflowId: `cr-${CR}`,
      correlationIds: ['corr_x', 'a+b(c)', 'tick`'],
      limit: 10,
    });
    const url = asked[0];
    expect(`${url?.origin ?? ''}${url?.pathname ?? ''}`).toBe(
      'https://loki.test/loki/api/v1/query_range',
    );
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      // Regex metacharacters escaped; a backtick (the string's end) as its hex escape.
      query: `{stack="rogo", level=~"${LEVELS}"} |~ \`${CR}|cr-${CR}|corr_x|a\\+b\\(c\\)|tick\\x60\``,
      start: `${String(QUERY.from.getTime())}000000`,
      end: `${String(QUERY.to.getTime())}000000`,
      limit: '11',
      direction: 'FORWARD',
    });
    await source.warnAndErrorLines({ ...QUERY, limit: 2000 });
    expect(asked[1]?.searchParams.get('limit')).toBe('2001');
  });

  // 6.2: the cut is Loki's now; one line past the limit says it was cut.
  it('cuts at `limit` lines and says it was cut', async () => {
    const lines = ['1', '2', '3'].map((n) => [n, `{"level":"error","msg":"m${n}"}`]);
    const { source } = recording({ data: { result: [{ values: lines }] } });
    expect(await source.warnAndErrorLines({ ...QUERY, limit: 2 })).toEqual({
      available: true,
      lines: ['{"level":"error","msg":"m1"}', '{"level":"error","msg":"m2"}'],
      truncated: true,
    });
    expect(await source.warnAndErrorLines({ ...QUERY, limit: 3 })).toMatchObject({
      truncated: false,
    });
  });

  it('an answer with no data is an empty read; a fetch that throws is unreachable', async () => {
    expect(await recording({}).source.warnAndErrorLines(QUERY)).toEqual({
      available: true,
      lines: [],
      truncated: false,
    });
    const down = new LokiRunLogSource({
      url: 'https://loki.test',
      fetch: () => Promise.reject(new Error('connect ECONNREFUSED')),
    });
    expect(await down.warnAndErrorLines(QUERY)).toEqual({
      available: false,
      reason: 'Loki unreachable: connect ECONNREFUSED',
    });
  });
});

// The LogQL against the shapes the stack really ships (6.1, 6.2). A Loki stand-in evaluates the
// query the adapter sends: `level` is the label Alloy lifts from a JSON line's `level` field
// (docker/alloy/base.alloy; a line with none has no label), the stream matcher tests it, the line
// filter is the regex in backticks. The lines are real ones, from an e2e stack's Loki after the
// oversize-result spec (cut where they ran long), the CR's id swapped for CR.
const WORKER_ERROR = `{"level":"error","time":"2026-10-26T17:41:17.166Z","service":"rogo-api","correlationId":"e0c552ad-6cbb-4ad2-b98a-362eaee66b91","activityType":"executeActivityFn","changeRequestId":"${CR}","direction":"result","bytes":3003344,"msg":"activity.payload.size"}`;
const SDK_WARN = `{"level":"warn","time":"2026-10-26T17:41:17.312Z","service":"rogo-api","sdkComponent":"workflow","taskQueue":"rogo-v9","workflowId":"cr-${CR}","workflowType":"crWorkflow","message":"Complete result exceeds size limit.","type":"ServerFailure","changeRequestId":"${CR}","msg":"step.call.failed"}`;
const SERVER_WARN = `{"level":"warn","ts":"2026-10-26T17:41:17.177Z","msg":"Blob data size exceeds the warning limit.","service":"frontend","wf-id":"cr-${CR}","wf-size":3003378,"blob-size-violation-operation":"RespondActivityTaskCompleted"}`;
const NUMERIC_ERROR = `{"level":50,"changeRequestId":"${CR}","msg":"numeric level"}`;
const INFO = `{"level":"info","changeRequestId":"${CR}","msg":"started"}`;
const OTHER_CR =
  '{"level":"error","changeRequestId":"11111111-2222-4333-8444-555555555555","msg":"x"}';
// The Temporal server writes JSON on every stack (temporalio/server); a logfmt line would carry no
// `level` field for Alloy to lift, so no label, so it is not read — pinned, not wanted.
const LOGFMT_SERVER = `level=warn msg="Blob data size exceeds the warning limit." wf-id=cr-${CR}`;
const PLAIN = `Prisma schema loaded for ${CR}`;

function levelLabel(line: string): string | null {
  try {
    const { level } = JSON.parse(line) as { level?: unknown };
    if (typeof level === 'string' || typeof level === 'number') return String(level);
    return null;
  } catch {
    return null;
  }
}

function evaluating(corpus: string[]) {
  const asked: string[] = [];
  const source = new LokiRunLogSource({
    url: 'https://loki.test',
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const query = url.searchParams.get('query') ?? '';
      asked.push(query);
      const m = /^\{stack="rogo", level=~"([^"]+)"\} \|~ `(.*)`$/.exec(query);
      if (m === null) return Promise.resolve(new Response('parse error', { status: 400 }));
      // The query under test, evaluated as Loki would: its regexes are the point.
      // eslint-disable-next-line security/detect-non-literal-regexp
      const level = new RegExp(`^(?:${m[1] ?? ''})$`);
      // eslint-disable-next-line security/detect-non-literal-regexp
      const line = new RegExp(m[2] ?? '');
      const limit = Number(url.searchParams.get('limit'));
      const values = corpus
        .map((l, i) => [String(i + 1), l] as [string, string])
        .filter(([, l]) => {
          const label = levelLabel(l);
          return label !== null && level.test(label) && line.test(l);
        })
        .slice(0, limit);
      return Promise.resolve(Response.json({ data: { result: [{ values }] } }));
    },
  });
  return { asked, source };
}

describe('LokiRunLogSource, the real shapes', () => {
  const corpus = [
    WORKER_ERROR,
    SERVER_WARN,
    SDK_WARN,
    NUMERIC_ERROR,
    INFO,
    OTHER_CR,
    LOGFMT_SERVER,
    PLAIN,
  ];

  it('a CR with no correlation ids: pino, SDK and Temporal server lines at warn or worse, by its id', async () => {
    const { source } = evaluating(corpus);
    expect(
      await source.warnAndErrorLines({ ...QUERY, workflowId: `cr-${CR}`, correlationIds: [] }),
    ).toEqual({
      available: true,
      lines: [WORKER_ERROR, SERVER_WARN, SDK_WARN, NUMERIC_ERROR],
      truncated: false,
    });
  });

  it('a correlation id alone still finds its line, whatever CR it names', async () => {
    const corr = '{"level":"warn","correlationId":"corr-api","msg":"slow"}';
    const { source } = evaluating([corr, INFO]);
    expect(
      await source.warnAndErrorLines({
        ...QUERY,
        changeRequestId: '99999999-0000-4000-8000-000000000000',
        correlationIds: ['corr-api'],
      }),
    ).toMatchObject({ lines: [corr] });
  });

  it('the limit counts warn-and-worse lines only: a chatty CR’s errors are not hidden by its info lines', async () => {
    const chatty = [...Array.from({ length: 50 }, () => INFO), WORKER_ERROR, SERVER_WARN];
    const { source } = evaluating(chatty);
    expect(await source.warnAndErrorLines({ ...QUERY, correlationIds: [], limit: 2 })).toEqual({
      available: true,
      lines: [WORKER_ERROR, SERVER_WARN],
      truncated: false,
    });
  });
});

// A Loki stand-in for `attemptLines`: both query shapes, the level matcher optional.
function loki(corpus: [string, string][]) {
  const asked: URL[] = [];
  const source = new LokiRunLogSource({
    url: 'https://loki.test',
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      asked.push(url);
      const query = url.searchParams.get('query') ?? '';
      const leveled = /^\{stack="rogo", level=~"([^"]+)"\} \|~ `(.*)`$/.exec(query);
      const anyLevel = /^\{stack="rogo"\} \|~ `(.*)`$/.exec(query);
      const filter = leveled?.[2] ?? anyLevel?.[1];
      if (filter === undefined) {
        return Promise.resolve(new Response('parse error', { status: 400 }));
      }
      // The query under test, evaluated as Loki would: its regexes are the point.
      const levels = leveled?.[1];
      // eslint-disable-next-line security/detect-non-literal-regexp
      const level = levels === undefined ? null : new RegExp(`^(?:${levels})$`);
      // eslint-disable-next-line security/detect-non-literal-regexp
      const line = new RegExp(filter);
      const limit = Number(url.searchParams.get('limit'));
      const values = corpus
        .filter(([, l]) => {
          const label = levelLabel(l);
          if (label === null) return false;
          return (level === null || level.test(label)) && line.test(l);
        })
        .slice(0, limit);
      return Promise.resolve(Response.json({ data: { result: [{ values }] } }));
    },
  });
  return { asked, source };
}

// `attemptLines` (_plans/cr-diagnosis-finds-the-cause.md, 3.2): a parked attempt's own lines at
// any level, a second query beside the warn-and-worse one (the level sits in the stream selector),
// merged oldest first and de-duplicated by timestamp and line. A stand-in evaluates both queries
// against a corpus of `[ns, line]` entries, as Loki would.
describe('LokiRunLogSource.attemptLines', () => {
  const REC = 'rec-dev-1';
  const ATTEMPT = { activityRecordId: REC, correlationId: 'corr-dev' };
  const AQ = { ...QUERY, workflowId: `cr-${CR}`, correlationIds: ['corr-dev'], limit: 2000 };
  const invariant = `{"level":"warn","service":"api","changeRequestId":"${CR}","msg":"invariant.violation"}`;
  const runStart = `{"level":"info","service":"worker","activityRecordId":"${REC}","correlationId":"corr-dev","msg":"harness.run.start"}`;
  const runEnd = `{"level":"info","service":"worker","activityRecordId":"${REC}","correlationId":"corr-dev","msg":"harness.run.end","stopReason":"end_turn"}`;
  const failed = `{"level":"error","service":"worker","activityRecordId":"${REC}","correlationId":"corr-dev","changeRequestId":"${CR}","msg":"executor.failed"}`;
  const debugOther = `{"level":"debug","service":"worker","correlationId":"corr-other","msg":"not ours"}`;

  it('two queries: warn-and-worse by the CR’s ids, and any level by the attempt’s record and correlation id', async () => {
    const { asked, source } = loki([]);
    await source.attemptLines({ ...AQ, attempt: ATTEMPT });
    expect(asked.map((u) => u.searchParams.get('query'))).toEqual([
      `{stack="rogo", level=~"${LEVELS}"} |~ \`${CR}|cr-${CR}|corr-dev\``,
      `{stack="rogo"} |~ \`${REC}|corr-dev\``,
    ]);
    for (const u of asked) {
      expect(u.searchParams.get('limit')).toBe('2001');
      expect(u.searchParams.get('direction')).toBe('FORWARD');
    }
  });

  it('400 invariant repeats and the worker lifecycle lines: the worker lines come back, merged by time, each once', async () => {
    const corpus: [string, string][] = [
      ['1000', runStart],
      ...Array.from({ length: 400 }, (_, n): [string, string] => [String(2000 + n), invariant]),
      ['5000', runEnd],
      ['5001', failed],
      ['5002', debugOther],
    ];
    const { source } = loki(corpus);
    const read = await source.attemptLines({ ...AQ, attempt: ATTEMPT });
    expect(read.available).toBe(true);
    if (!read.available) return;
    expect(read.truncated).toBe(false);
    expect(read.entries).toHaveLength(403);
    expect(read.entries[0]).toEqual({ line: runStart, attempt: true });
    expect(read.entries.slice(1, 401).every((e) => e.line === invariant && !e.attempt)).toBe(true);
    // Found by both queries (warn-and-worse, and the attempt's): once, as the attempt's.
    expect(read.entries.slice(401)).toEqual([
      { line: runEnd, attempt: true },
      { line: failed, attempt: true },
    ]);
  });

  it('either read cut is `truncated`; either read failing is the whole read unavailable', async () => {
    const corpus: [string, string][] = [
      ['1', runStart],
      ['2', runEnd],
      ['3', failed],
    ];
    const cut = await loki(corpus).source.attemptLines({ ...AQ, limit: 2, attempt: ATTEMPT });
    expect(cut).toMatchObject({ available: true, truncated: true });

    let calls = 0;
    const half = new LokiRunLogSource({
      url: 'https://loki.test',
      fetch: () => {
        calls += 1;
        return Promise.resolve(
          calls === 2
            ? new Response('no', { status: 500, statusText: 'Internal Server Error' })
            : Response.json({ data: { result: [] } }),
        );
      },
    });
    expect(await half.attemptLines({ ...AQ, attempt: ATTEMPT })).toEqual({
      available: false,
      reason: 'Loki answered 500 Internal Server Error',
    });
    expect(
      await new LokiRunLogSource({ url: undefined }).attemptLines({ ...AQ, attempt: ATTEMPT }),
    ).toEqual({ available: false, reason: 'LOKI_URL is not set' });
  });
});

// run-logging 1.3 (_plans/run-logging/run-logging-and-error-handling.md): `narrativeLines` and the
// stack's `project` filter. A Loki stand-in that evaluates the LogQL the adapter sends against
// entries carrying their stream labels — `project` and `service` from discovery, `level` and `kind`
// as Alloy lifts them from the line — and, after 1.1, a `changeRequestId` structured metadata key
// the queries never need: the match is the ids as text, which every metadata value was copied from.
interface Shipped {
  project: string;
  service: string;
  line: string;
  // Structured metadata (base.alloy, 1.1); absent on a line shipped before it.
  metadata?: { changeRequestId: string };
}

function labelsOf(entry: Shipped): Record<string, string> {
  const labels: Record<string, string> = {
    stack: 'rogo',
    project: entry.project,
    service: entry.service,
  };
  try {
    const o = JSON.parse(entry.line) as { level?: unknown; kind?: unknown };
    if (typeof o.level === 'string' || typeof o.level === 'number')
      labels['level'] = String(o.level);
    if (typeof o.kind === 'string') labels['kind'] = o.kind;
  } catch {
    // plain text: no level, no kind
  }
  return labels;
}

// One `name op "value"` matcher, as LogQL reads it (an absent label is the empty string).
function matches(labels: Record<string, string>, matcher: string): boolean {
  const m = /^\s*([a-zA-Z_]+)\s*(=~|!=|=)\s*"([^"]*)"\s*$/.exec(matcher);
  if (m === null) throw new Error(`unparsed matcher: ${matcher}`);
  const [, name = '', op, value = ''] = m;
  const actual = new Map(Object.entries(labels)).get(name) ?? '';
  // The query under test, evaluated as Loki would: its regexes are the point.
  // eslint-disable-next-line security/detect-non-literal-regexp
  if (op === '=~') return new RegExp(`^(?:${value})$`).test(actual);
  if (op === '!=') return actual !== value;
  return actual === value;
}

// Whether Loki returns `e`: every selector matcher, the line filter, and one matcher of each
// label-filter stage.
function kept(e: Shipped, selector: string[], line: RegExp, stages: string[][]): boolean {
  const labels = labelsOf(e);
  const anyOf = (ms: string[]): boolean => ms.some((sm) => matches(labels, sm));
  return (
    selector.every((sm) => matches(labels, sm)) &&
    line.test(e.line) &&
    stages.every((ms) => anyOf(ms))
  );
}

function lokiOf(entries: Shipped[], project?: string) {
  const asked: string[] = [];
  const source = new LokiRunLogSource({
    url: 'https://loki.test',
    ...(project !== undefined && { project }),
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const query = url.searchParams.get('query') ?? '';
      asked.push(query);
      const m = /^\{([^}]*)\} \|~ `([^`]*)`(.*)$/.exec(query);
      if (m === null) return Promise.resolve(new Response('parse error', { status: 400 }));
      const selector = (m[1] ?? '').split(', ');
      // eslint-disable-next-line security/detect-non-literal-regexp
      const line = new RegExp(m[2] ?? '');
      // Each `| a op "x" or b op "y"` stage: any of its matchers.
      const stages = (m[3] ?? '')
        .split(' | ')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map((s) => s.replace(/^\|\s*/, '').split(' or '));
      const limit = Number(url.searchParams.get('limit'));
      const values = entries
        .map((e, i): [string, Shipped] => [String(i + 1), e])
        .filter(([, e]) => kept(e, selector, line, stages))
        .slice(0, limit)
        .map(([at, e]): [string, string] => [at, e.line]);
      return Promise.resolve(Response.json({ data: { result: [{ values }] } }));
    },
  });
  return { asked, source };
}

describe('LokiRunLogSource.narrativeLines and the stack filter', () => {
  const DEV_CR = '22222222-3333-4444-8555-666666666666';
  const NQ = {
    ...QUERY,
    workflowId: `cr-${CR}`,
    correlationIds: [],
    level: 'warn' as const,
    narrative: false,
  };
  const local = (service: string, line: string, metadata = true): Shipped => ({
    project: 'rogo-local',
    service,
    line,
    ...(metadata && { metadata: { changeRequestId: CR } }),
  });
  // A line written after 1.1 (the frame's ids, the metadata) and one shipped before it.
  const STEP_ENTERED = `{"level":"info","service":"rogo-api","changeRequestId":"${CR}","activityRecordId":"rec-1","msg":"step.entered"}`;
  const PRE_11_WARN = `{"level":"warn","service":"rogo-api","msg":"step.call.failed","detail":"for ${CR}"}`;
  const DEBUG_TOOL = `{"level":"debug","service":"rogo-api","changeRequestId":"${CR}","msg":"harness.run.tool"}`;
  const AUDIT = `{"level":"info","kind":"audit","subject":{"changeRequestId":"${CR}"},"msg":"audit gate.decided"}`;
  const corpus: Shipped[] = [
    local('worker', STEP_ENTERED),
    local('worker', PRE_11_WARN, false),
    local('worker', DEBUG_TOOL),
    local('worker', AUDIT),
    // The Temporal server's line names the CR by its workflow id only (no metadata before 1.1).
    local('temporal', SERVER_WARN, false),
    local('api', PLAIN, false),
    local('api', OTHER_CR, false),
  ];

  it('no project told: the warn-and-error query is the one it always was', async () => {
    const { asked, source } = lokiOf([]);
    await source.warnAndErrorLines({ ...QUERY, workflowId: `cr-${CR}`, correlationIds: [] });
    expect(asked[0]).toBe(`{stack="rogo", level=~"${LEVELS}"} |~ \`${CR}|cr-${CR}\``);
  });

  it('with a project: every read keeps this project’s lines and the shared Temporal server’s', async () => {
    const { asked, source } = lokiOf([], 'rogo-local');
    const tail = ' | project="rogo-local" or service="temporal"';
    await source.warnAndErrorLines({ ...QUERY, workflowId: `cr-${CR}`, correlationIds: [] });
    await source.attemptLines({
      ...QUERY,
      workflowId: `cr-${CR}`,
      correlationIds: [],
      attempt: { activityRecordId: 'rec-1', correlationId: null },
    });
    await source.narrativeLines({ ...NQ, level: 'info' });
    expect(asked).toEqual([
      `{stack="rogo", level=~"${LEVELS}"} |~ \`${CR}|cr-${CR}\`${tail}`,
      `{stack="rogo", level=~"${LEVELS}"} |~ \`${CR}|cr-${CR}\`${tail}`,
      `{stack="rogo"} |~ \`rec-1\`${tail}`,
      `{stack="rogo", kind!="audit", level=~"info|30|${LEVELS}"} |~ \`${CR}|cr-${CR}\`${tail}`,
    ]);
  });

  it('a CR with no correlation ids: a line shipped before 1.1 (no metadata) and a `wf-id` server line are found', async () => {
    const { source } = lokiOf(corpus, 'rogo-local');
    expect(await source.narrativeLines(NQ)).toEqual({
      available: true,
      lines: [PRE_11_WARN, SERVER_WARN],
      truncated: false,
    });
  });

  it('`level: info` adds the narrative, `debug` every line (plain text too); audit lines stay out', async () => {
    const { source } = lokiOf(corpus, 'rogo-local');
    expect(await source.narrativeLines({ ...NQ, level: 'info' })).toMatchObject({
      lines: [STEP_ENTERED, PRE_11_WARN, SERVER_WARN],
    });
    expect(await source.narrativeLines({ ...NQ, level: 'debug' })).toMatchObject({
      lines: [STEP_ENTERED, PRE_11_WARN, DEBUG_TOOL, SERVER_WARN, PLAIN],
    });
    expect(await source.narrativeLines({ ...NQ, level: 'error' })).toMatchObject({ lines: [] });
  });

  it('`narrative: true` merges the audit lines in, at whatever level is asked', async () => {
    const { asked, source } = lokiOf(corpus, 'rogo-local');
    expect(await source.narrativeLines({ ...NQ, narrative: true })).toMatchObject({
      lines: [PRE_11_WARN, AUDIT, SERVER_WARN],
    });
    expect(asked[0]).toBe(
      `{stack="rogo"} |~ \`${CR}|cr-${CR}\` | project="rogo-local" or service="temporal" | level=~"${LEVELS}" or kind="audit"`,
    );
    expect(await source.narrativeLines({ ...NQ, level: 'debug', narrative: true })).toMatchObject({
      lines: [STEP_ENTERED, PRE_11_WARN, DEBUG_TOOL, AUDIT, SERVER_WARN, PLAIN],
    });
  });

  it('a develop CR id read on local returns nothing: develop’s lines carry develop’s project', async () => {
    const develop: Shipped[] = [
      {
        project: 'rogo-develop',
        service: 'worker-develop',
        line: `{"level":"error","changeRequestId":"${DEV_CR}","msg":"executor.failed"}`,
        metadata: { changeRequestId: DEV_CR },
      },
      {
        project: 'rogo-develop',
        service: 'api-develop',
        line: `{"level":"info","changeRequestId":"${DEV_CR}","msg":"step.entered"}`,
        metadata: { changeRequestId: DEV_CR },
      },
    ];
    const onLocal = lokiOf(develop, 'rogo-local').source;
    expect(
      await onLocal.narrativeLines({
        ...NQ,
        changeRequestId: DEV_CR,
        workflowId: `cr-${DEV_CR}`,
        level: 'debug',
        narrative: true,
      }),
    ).toEqual({ available: true, lines: [], truncated: false });
    // Read as develop, the same lines are its own.
    const onDevelop = lokiOf(develop, 'rogo-develop').source;
    expect(
      await onDevelop.narrativeLines({
        ...NQ,
        changeRequestId: DEV_CR,
        workflowId: `cr-${DEV_CR}`,
        level: 'debug',
      }),
    ).toMatchObject({ lines: develop.map((e) => e.line) });
  });

  it('develop’s CR still finds the shared Temporal server’s line, which carries local’s project', async () => {
    const server = `{"level":"warn","msg":"Blob data size exceeds the warning limit.","service":"frontend","wf-id":"cr-${DEV_CR}"}`;
    const { source } = lokiOf(
      [{ project: 'rogo-local', service: 'temporal', line: server }],
      'rogo-develop',
    );
    expect(
      await source.narrativeLines({ ...NQ, changeRequestId: DEV_CR, workflowId: `cr-${DEV_CR}` }),
    ).toMatchObject({ lines: [server] });
  });

  it('says why when Loki is not there', async () => {
    expect(await new LokiRunLogSource({ url: undefined }).narrativeLines(NQ)).toEqual({
      available: false,
      reason: 'LOKI_URL is not set',
    });
  });
});

// run-logging 1.3: the run record reads at most 2000 lines. A CR whose warns fill them keeps its
// errors: a cut read asks again for error-and-worse and keeps those first.
describe('LokiRunLogSource.warnAndErrorLines, a cut read keeps its errors', () => {
  const warn = (n: number): string =>
    `{"level":"warn","changeRequestId":"${CR}","msg":"invariant.violation","n":${String(n)}}`;
  const LATE_ERROR = `{"level":"error","changeRequestId":"${CR}","msg":"executor.failed"}`;

  it('2100 warns then an error, limit 2000: the error is kept, the oldest 1999 warns beside it', async () => {
    const corpus = [...Array.from({ length: 2100 }, (_, n) => warn(n)), LATE_ERROR];
    const { asked, source } = lokiOf(
      corpus.map((line) => ({ project: 'rogo-local', service: 'worker', line })),
    );
    const read = await source.warnAndErrorLines({ ...QUERY, correlationIds: [], limit: 2000 });
    expect(read.available).toBe(true);
    if (!read.available) return;
    expect(read.truncated).toBe(true);
    expect(read.lines).toHaveLength(2000);
    expect(read.lines.at(-1)).toBe(LATE_ERROR);
    expect(read.lines.slice(0, 1999)).toEqual(corpus.slice(0, 1999));
    expect(asked).toHaveLength(2);
  });

  it('a read that is not cut asks once', async () => {
    const { asked, source } = evaluating([warn(1), LATE_ERROR]);
    expect(await source.warnAndErrorLines({ ...QUERY, correlationIds: [] })).toMatchObject({
      lines: [warn(1), LATE_ERROR],
      truncated: false,
    });
    expect(asked).toHaveLength(1);
  });
});

// A Loki that answers `values` to every read, recording each URL asked.
function source(values: [string, string][], asked: URL[]): LokiRunLogSource {
  return new LokiRunLogSource({
    url: 'https://loki.test',
    fetch: (input) => {
      asked.push(new URL(input instanceof Request ? input.url : input));
      return Promise.resolve(Response.json({ data: { result: [{ values }] } }));
    },
  });
}

// A timestamp in ns, and a line, for the cut-group case below.
const nsAt = (n: number): string => `17000000000000000${String(n).padStart(2, '0')}`;
const msgLine = (m: string): string => `{"level":"info","changeRequestId":"${CR}","msg":"${m}"}`;

// cr-assist-tool-limits 2.3: a paged read keeps Loki's nanosecond timestamps, orders lines sharing
// one by text, starts at the cursor's own nanosecond and skips the lines already returned there.
describe('LokiRunLogSource.pageLines', () => {
  const T = '1700000000000000001';
  const lineOf = (msg: string): string =>
    `{"level":"info","changeRequestId":"${CR}","msg":"${msg}"}`;

  const FOUR: [string, string][] = [
    [T, lineOf('b')],
    [T, lineOf('a')],
    ['1700000000000000000', lineOf('first')],
    ['1700000000000000002', lineOf('last')],
  ];
  const fromStart = { ...QUERY, workflowId: `cr-${CR}`, level: 'info', narrative: false } as const;

  it('from the window’s start: time order, ties by text and ranked', async () => {
    const asked: URL[] = [];
    const page = await source(FOUR, asked).pageLines({
      ...fromStart,
      limit: 4,
      after: null,
      attempt: null,
    });
    expect(page).toEqual({
      available: true,
      lines: [
        { line: lineOf('first'), at: '1700000000000000000', tie: 0 },
        { line: lineOf('a'), at: T, tie: 0 },
        { line: lineOf('b'), at: T, tie: 1 },
        { line: lineOf('last'), at: '1700000000000000002', tie: 0 },
      ],
      more: false,
    });
    expect(asked[0]?.searchParams.get('start')).toBe(`${String(QUERY.from.getTime())}000000`);
    expect(asked[0]?.searchParams.get('limit')).toBe('5');
  });

  it('a read cut at its limit: its last timestamp group is left for the next page, `more` said', async () => {
    const page = await source(FOUR, []).pageLines({
      ...fromStart,
      limit: 3,
      after: null,
      attempt: null,
    });
    expect(page).toEqual({
      available: true,
      lines: [{ line: lineOf('first'), at: '1700000000000000000', tie: 0 }],
      more: true,
    });
  });

  it('from a cursor: Loki asked from its nanosecond, the lines already returned there skipped', async () => {
    const asked: URL[] = [];
    const page = await source(
      [
        [T, lineOf('a')],
        [T, lineOf('b')],
        [T, lineOf('c')],
        ['1700000000000000002', lineOf('d')],
      ],
      asked,
    ).pageLines({
      ...QUERY,
      workflowId: `cr-${CR}`,
      limit: 5,
      level: 'info',
      narrative: false,
      after: { at: T, skip: 2 },
      attempt: null,
    });
    expect(page).toEqual({
      available: true,
      lines: [
        { line: lineOf('c'), at: T, tie: 2 },
        { line: lineOf('d'), at: '1700000000000000002', tie: 0 },
      ],
      more: false,
    });
    expect(asked[0]?.searchParams.get('start')).toBe(T);
    // The two skipped lines are asked for on top of the limit, and one more.
    expect(asked[0]?.searchParams.get('limit')).toBe('8');
  });

  it('with an attempt: the LogQL matches its record and correlation ids alone, at the level', async () => {
    const asked: URL[] = [];
    await source([], asked).pageLines({
      ...QUERY,
      workflowId: `cr-${CR}`,
      limit: 5,
      level: 'info',
      narrative: false,
      after: null,
      attempt: { activityRecordId: 'rec-1', correlationId: 'corr-a' },
    });
    expect(asked[0]?.searchParams.get('query')).toBe(
      `{stack="rogo", kind!="audit", level=~"info|30|${LEVELS}"} |~ \`rec-1|corr-a\``,
    );
  });

  it('no LOKI_URL: unavailable, said', async () => {
    const page = await new LokiRunLogSource({ url: undefined }).pageLines({
      ...QUERY,
      workflowId: `cr-${CR}`,
      limit: 5,
      level: 'info',
      narrative: false,
      after: null,
      attempt: null,
    });
    expect(page).toEqual({ available: false, reason: 'LOKI_URL is not set' });
  });
});

// The audit's case (cr-assist-tool-limits 2.3): Loki cuts at its limit inside a group of lines
// that share a timestamp, in an order of its own. The cut group is left for the next page, so
// paging loses and repeats nothing whatever order Loki returns that group in.
describe('LokiRunLogSource.pageLines, a timestamp group cut at the limit', () => {
  const at = nsAt;
  const msg = msgLine;
  // Loki's own order: timestamp, and within one the order it stored them (not by text).
  const STORE: [string, string][] = [
    [at(1), msg('a')],
    [at(2), msg('x')],
    [at(2), msg('w')],
    [at(3), msg('b')],
  ];

  function lokiLimited(): LokiRunLogSource {
    return new LokiRunLogSource({
      url: 'https://loki.test',
      fetch: (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const start = BigInt(url.searchParams.get('start') ?? '0');
        const limit = Number(url.searchParams.get('limit'));
        const values = STORE.filter(([t]) => BigInt(t) >= start).slice(0, limit);
        return Promise.resolve(Response.json({ data: { result: [{ values }] } }));
      },
    });
  }

  it('reads every line once, in time-then-text order, a page of 1 at a time', async () => {
    const source = lokiLimited();
    const read: string[] = [];
    let after: { at: string; skip: number } | null = null;
    for (let guard = 0; guard < 20; guard += 1) {
      const page = await source.pageLines({
        ...QUERY,
        from: new Date(0),
        workflowId: `cr-${CR}`,
        limit: 1,
        level: 'info',
        narrative: false,
        after,
        attempt: null,
      });
      if (!page.available) throw new Error(page.reason);
      read.push(...page.lines.map((l) => l.line));
      const last = page.lines.at(-1);
      if (!page.more || last === undefined) break;
      after = { at: last.at, skip: last.tie + 1 };
    }
    expect(read).toEqual([msg('a'), msg('w'), msg('x'), msg('b')]);
  });
});
