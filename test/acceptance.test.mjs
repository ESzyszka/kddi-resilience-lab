// Independent acceptance suite for the Satellite-to-AI Resilience Lab, derived from docs/CONTRACT.md.
// Every test launches a fresh `node server.js` with PORT=0 so in-memory state and counters start at zero.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = JSON.parse(readFileSync(path.join(ROOT, 'test', 'fixtures', 'inspections.json'), 'utf8'));

const STARTUP_TIMEOUT_MS = 5000;
const REQUEST_TIMEOUT_MS = 5000;
const SETTLE_TIMEOUT_MS = 8000;
const TEST_TIMEOUT_MS = 30000;
const POLL_INTERVAL_MS = 20;
// Client-side timestamps bracket server events only loosely; this absorbs millisecond timer rounding.
const TIMER_TOLERANCE_MS = 5;

const STATES = new Set(['queued', 'processing', 'retry-wait', 'completed', 'failed']);
const TERMINAL = new Set(['completed', 'failed']);
const SCENARIOS = new Set(['normal', 'response-lost', 'processing-unavailable']);
const EVENT_TYPES = new Set([
  'submission-attempt',
  'job-created',
  'processing-started',
  'processing-unavailable',
  'processing-completed',
  'processing-failed',
  'response-lost',
]);
const METRIC_FIELDS = ['logicalInspections', 'submissionAttempts', 'jobsCreated', 'processingAttempts'];

const children = new Set();
function killAll() {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}
process.on('exit', killAll);
after(killAll);

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    children.delete(child);
    return;
  }
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const result = await Promise.race([exited.then(() => 'exited'), delay(2000).then(() => 'timeout')]);
  if (result === 'timeout') {
    child.kill('SIGKILL');
    await Promise.race([exited, delay(2000)]);
  }
  children.delete(child);
}

async function startServer(t) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  t.after(() => stopServer(child));
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server did not print "Listening on http://127.0.0.1:<port>" within ${STARTUP_TIMEOUT_MS} ms; stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`));
    }, STARTUP_TIMEOUT_MS);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/Listening on (http:\/\/127\.0\.0\.1:([1-9]\d*))/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`server exited before listening (code=${code}, signal=${signal}); stderr=${JSON.stringify(stderr)}`));
    });
  });
  return { origin, port: Number(new URL(origin).port), child, stderr: () => stderr };
}

function readResponse(res, resolve, reject) {
  let data = '';
  res.setEncoding('utf8');
  res.on('data', (chunk) => {
    data += chunk;
  });
  res.on('error', reject);
  res.on('end', () => {
    let json;
    try {
      json = data ? JSON.parse(data) : undefined;
    } catch {
      json = undefined;
    }
    resolve({ status: res.statusCode, headers: res.headers, text: data, json });
  });
}

// contentType: undefined -> application/json, null -> header omitted.
function httpRequest(origin, method, pathname, { body, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, origin);
    const headers = {};
    let payload;
    if (body !== undefined) {
      payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      headers['content-length'] = payload.length;
      if (contentType !== null) headers['content-type'] = contentType ?? 'application/json';
    }
    const req = http.request(url, { method, headers, agent: false }, (res) => readResponse(res, resolve, reject));
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error(`${method} ${pathname} timed out after ${REQUEST_TIMEOUT_MS} ms`)));
    req.on('error', reject);
    req.end(payload);
  });
}

function postInspection(origin, payload, contentType) {
  return httpRequest(origin, 'POST', '/api/inspections', { body: payload, contentType });
}

async function getJson(origin, pathname) {
  const res = await httpRequest(origin, 'GET', pathname);
  assert.equal(res.status, 200, `GET ${pathname} expected 200, got ${res.status} ${res.text}`);
  assert.notEqual(res.json, undefined, `GET ${pathname} did not return JSON: ${res.text}`);
  return res.json;
}

async function getMetrics(origin) {
  const metrics = await getJson(origin, '/api/metrics');
  assert.equal(typeof metrics, 'object');
  assert.ok(!Array.isArray(metrics), 'metrics must be a direct object');
  const picked = {};
  for (const field of METRIC_FIELDS) {
    assert.ok(Number.isInteger(metrics[field]) && metrics[field] >= 0, `metrics.${field} must be a non-negative integer: ${JSON.stringify(metrics)}`);
    picked[field] = metrics[field];
  }
  return picked;
}

function metricsOf(logicalInspections, submissionAttempts, jobsCreated, processingAttempts) {
  return { logicalInspections, submissionAttempts, jobsCreated, processingAttempts };
}

function assertEventShapes(events) {
  assert.ok(Array.isArray(events), `events must be a direct array: ${JSON.stringify(events)}`);
  events.forEach((event, index) => {
    const where = `event[${index}] ${JSON.stringify(event)}`;
    assert.equal(event.seq, index + 1, `seq must start at 1 and increase by 1: ${where}`);
    assert.ok(EVENT_TYPES.has(event.type), `unknown event type: ${where}`);
    assert.equal(typeof event.requestId, 'string', `requestId must be a string: ${where}`);
    assert.ok(event.jobId === null || typeof event.jobId === 'string', `jobId must be string or null: ${where}`);
    switch (event.type) {
      case 'submission-attempt':
        assert.ok(SCENARIOS.has(event.scenario), `submission-attempt scenario: ${where}`);
        break;
      case 'job-created':
        assert.equal(typeof event.jobId, 'string', where);
        assert.equal(event.state, 'queued', where);
        break;
      case 'processing-started':
        assert.equal(typeof event.jobId, 'string', where);
        assert.equal(event.state, 'processing', where);
        assert.ok(Number.isInteger(event.attempt) && event.attempt >= 1, where);
        break;
      case 'processing-unavailable':
        assert.equal(typeof event.jobId, 'string', where);
        assert.equal(event.state, 'retry-wait', where);
        assert.equal(event.attempt, 1, where);
        assert.equal(event.retryDelayMs, 1000, where);
        break;
      case 'processing-completed':
        assert.equal(typeof event.jobId, 'string', where);
        assert.equal(event.state, 'completed', where);
        assert.ok(Number.isInteger(event.attempt) && event.attempt >= 1, where);
        break;
      case 'processing-failed':
        assert.equal(event.state, 'failed', where);
        break;
      case 'response-lost':
        assert.equal(typeof event.jobId, 'string', where);
        assert.equal(event.state, 'queued', where);
        break;
      default:
        break;
    }
  });
  return events;
}

async function getEvents(origin) {
  return assertEventShapes(await getJson(origin, '/api/events'));
}

function assertSnapshot(snapshot, label) {
  const where = `${label}: ${JSON.stringify(snapshot)}`;
  assert.equal(typeof snapshot, 'object', where);
  assert.ok(snapshot !== null && !Array.isArray(snapshot), `snapshot must be a direct job object: ${where}`);
  for (const key of ['jobId', 'requestId', 'state', 'result', 'processingAttempts']) {
    assert.ok(Object.hasOwn(snapshot, key), `snapshot missing ${key}: ${where}`);
  }
  assert.equal(typeof snapshot.jobId, 'string', where);
  assert.match(snapshot.jobId, /^[A-Za-z0-9._~-]+$/, `jobId must be a non-empty URL-safe string: ${where}`);
  assert.equal(typeof snapshot.requestId, 'string', where);
  assert.ok(STATES.has(snapshot.state), `unknown state: ${where}`);
  assert.ok(Number.isInteger(snapshot.processingAttempts) && snapshot.processingAttempts >= 0, where);
  if (snapshot.state === 'completed') {
    assert.equal(typeof snapshot.result, 'object', where);
    assert.ok(snapshot.result !== null, `completed result must not be null: ${where}`);
    assert.equal(typeof snapshot.result.summary, 'string', where);
  } else {
    assert.equal(snapshot.result, null, `result must be null outside completed: ${where}`);
  }
  return snapshot;
}

function pickSnapshot(snapshot) {
  const { jobId, requestId, state, result, processingAttempts } = snapshot;
  return { jobId, requestId, state, result, processingAttempts };
}

async function waitForTerminal(origin, pathname, label, observed = []) {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let last;
  while (Date.now() < deadline) {
    last = assertSnapshot(await getJson(origin, pathname), label);
    observed.push(last);
    if (TERMINAL.has(last.state)) return last;
    await delay(POLL_INTERVAL_MS);
  }
  throw new Error(`${label}: job did not reach a terminal state within ${SETTLE_TIMEOUT_MS} ms; last=${JSON.stringify(last)}`);
}

// Writes the request over a raw TCP socket and records every byte the server sends back.
function rawPost(port, payload) {
  return new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify(payload));
    const socket = net.connect(port, '127.0.0.1');
    const chunks = [];
    let error = null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      socket.destroy();
    }, REQUEST_TIMEOUT_MS);
    socket.on('connect', () => {
      socket.write(
        `POST /api/inspections HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`,
      );
      socket.write(body);
    });
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', (err) => {
      error = err;
    });
    socket.on('close', () => {
      clearTimeout(timer);
      const received = Buffer.concat(chunks);
      resolve({ bytes: received.length, received: received.toString('latin1'), error: error ? error.code || error.message : null, timedOut });
    });
  });
}

// Uses the standard HTTP client and reports whether any response arrived before the connection failed.
function httpPostObservingLoss(origin, payload) {
  return new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify(payload));
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const req = http.request(new URL('/api/inspections', origin), {
      method: 'POST',
      agent: false,
      headers: { 'content-type': 'application/json', 'content-length': body.length },
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy();
      finish({ response: null, error: null, timedOut: true });
    });
    req.on('response', (res) => {
      readResponse(res, (r) => finish({ response: r, error: null, timedOut: false }), (err) => finish({ response: { status: res.statusCode }, error: err.code || err.message, timedOut: false }));
    });
    req.on('error', (err) => finish({ response: null, error: err.code || err.message, timedOut: false }));
    req.end(body);
  });
}

// Opens every connection and sends all headers first, then releases every body in the same tick,
// so the server has all requests in flight at once.
async function overlappingPosts(origin, payloads) {
  const url = new URL('/api/inspections', origin);
  const pending = payloads.map((payload) => {
    const body = Buffer.from(JSON.stringify(payload));
    let req;
    const done = new Promise((resolve, reject) => {
      req = http.request(url, {
        method: 'POST',
        agent: false,
        headers: { 'content-type': 'application/json', 'content-length': body.length },
      }, (res) => readResponse(res, resolve, reject));
      req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('overlapping POST timed out')));
      req.on('error', reject);
    });
    const connected = new Promise((resolve) => {
      req.on('socket', (socket) => {
        if (socket.connecting) socket.once('connect', resolve);
        else resolve();
      });
    });
    req.flushHeaders();
    return { req, body, done, connected };
  });
  await Promise.all(pending.map((p) => Promise.race([p.connected, p.done.then(() => {}, () => {})])));
  await delay(50);
  for (const p of pending) p.req.end(p.body);
  return Promise.all(pending.map((p) => p.done));
}

function eventsFor(events, requestId) {
  return events.filter((event) => event.requestId === requestId);
}

test('normal submission completes once with truthful snapshot, metrics, and events', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const f = FIXTURES.normal;

  assert.deepEqual(await getMetrics(origin), metricsOf(0, 0, 0, 0));
  assert.deepEqual(await getEvents(origin), []);

  const res = await postInspection(origin, { requestId: f.requestId, text: f.text, scenario: f.scenario }, 'application/json; charset=utf-8');
  assert.equal(res.status, 202, `expected 202 for new acceptance, got ${res.status} ${res.text}`);
  assertSnapshot(res.json, 'POST reply');
  const jobId = res.json.jobId;
  assert.deepEqual(pickSnapshot(res.json), { jobId, requestId: f.requestId, state: 'queued', result: null, processingAttempts: 0 });

  const observed = [];
  const final = await waitForTerminal(origin, `/api/jobs/${encodeURIComponent(jobId)}`, 'job lookup', observed);
  for (const snap of observed) {
    assert.equal(snap.jobId, jobId);
    assert.ok(['queued', 'processing', 'completed'].includes(snap.state), `unexpected state on normal path: ${JSON.stringify(snap)}`);
  }
  const expectedFinal = { jobId, requestId: f.requestId, state: 'completed', result: { summary: f.expectedSummary }, processingAttempts: 1 };
  assert.deepEqual(pickSnapshot(final), expectedFinal);
  const byRequest = assertSnapshot(await getJson(origin, `/api/requests/${f.requestId}`), 'request lookup');
  assert.deepEqual(pickSnapshot(byRequest), expectedFinal);

  assert.deepEqual(await getMetrics(origin), metricsOf(1, 1, 1, 1));
  const events = await getEvents(origin);
  assert.deepEqual(events.map((e) => e.type), ['submission-attempt', 'job-created', 'processing-started', 'processing-completed']);
  assert.ok(events.every((e) => e.requestId === f.requestId), JSON.stringify(events));
  assert.equal(events[0].jobId, null);
  assert.equal(events[0].scenario, 'normal');
  assert.ok(events.slice(1).every((e) => e.jobId === jobId), `job events must reference ${jobId}: ${JSON.stringify(events)}`);
  assert.equal(events[2].attempt, 1);
  assert.equal(events[3].attempt, 1);

  const metricsBefore = await getMetrics(origin);
  const eventsBefore = await getEvents(origin);
  const missingJob = await httpRequest(origin, 'GET', '/api/jobs/no-such-job');
  assert.equal(missingJob.status, 404);
  assert.deepEqual(missingJob.json, { error: 'not_found' });
  const missingRequest = await httpRequest(origin, 'GET', '/api/requests/no-such-request');
  assert.equal(missingRequest.status, 404);
  assert.deepEqual(missingRequest.json, { error: 'not_found' });
  await getJson(origin, `/api/jobs/${encodeURIComponent(jobId)}`);
  await getJson(origin, `/api/requests/${f.requestId}`);
  assert.deepEqual(await getMetrics(origin), metricsBefore, 'GETs must not change counters');
  assert.deepEqual(await getEvents(origin), eventsBefore, 'GETs must not emit events');
});

test('invalid submissions return 400 invalid_request without touching counters or events', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const valid = { requestId: 'accept-invalid-1', text: 'Check relay antenna', scenario: 'normal' };
  const json = (obj) => JSON.stringify(obj);
  const cases = [
    { label: 'text/plain media type', body: json(valid), contentType: 'text/plain' },
    { label: 'missing content type', body: json(valid), contentType: null },
    { label: 'form media type', body: json(valid), contentType: 'application/x-www-form-urlencoded' },
    { label: 'malformed JSON', body: '{"requestId":"accept-invalid-1","text":' },
    { label: 'JSON array', body: json([valid]) },
    { label: 'JSON null', body: 'null' },
    { label: 'missing requestId', body: json({ text: valid.text, scenario: valid.scenario }) },
    { label: 'missing text', body: json({ requestId: valid.requestId, scenario: valid.scenario }) },
    { label: 'missing scenario', body: json({ requestId: valid.requestId, text: valid.text }) },
    { label: 'extra field', body: json({ ...valid, priority: 'high' }) },
    { label: 'empty requestId', body: json({ ...valid, requestId: '' }) },
    { label: 'requestId with space', body: json({ ...valid, requestId: 'accept invalid' }) },
    { label: 'requestId with dot', body: json({ ...valid, requestId: 'accept.invalid' }) },
    { label: 'requestId with leading space', body: json({ ...valid, requestId: ' accept-invalid-1' }) },
    { label: 'requestId of 129 chars', body: json({ ...valid, requestId: 'a'.repeat(129) }) },
    { label: 'numeric requestId', body: json({ ...valid, requestId: 42 }) },
    { label: 'empty text', body: json({ ...valid, text: '' }) },
    { label: 'whitespace-only text', body: json({ ...valid, text: ' \n\t ' }) },
    { label: 'non-string text', body: json({ ...valid, text: 7 }) },
    { label: 'scenario case-folded', body: json({ ...valid, scenario: 'Normal' }) },
    { label: 'scenario with leading space', body: json({ ...valid, scenario: ' normal' }) },
    { label: 'scenario with trailing space', body: json({ ...valid, scenario: 'normal ' }) },
    { label: 'unknown scenario', body: json({ ...valid, scenario: 'meltdown' }) },
    { label: 'null scenario', body: json({ ...valid, scenario: null }) },
  ];
  for (const c of cases) {
    const res = await postInspection(origin, c.body, c.contentType);
    assert.equal(res.status, 400, `${c.label}: expected 400, got ${res.status} ${res.text}`);
    assert.deepEqual(res.json, { error: 'invalid_request' }, `${c.label}: ${res.text}`);
  }
  assert.deepEqual(await getMetrics(origin), metricsOf(0, 0, 0, 0), 'invalid POSTs must not change metrics');
  assert.deepEqual(await getEvents(origin), [], 'invalid POSTs must not emit events');
  const lookup = await httpRequest(origin, 'GET', `/api/requests/${valid.requestId}`);
  assert.equal(lookup.status, 404, 'invalid POSTs must not register a request');

  const maxId = 'b'.repeat(128);
  const created = await postInspection(origin, { requestId: maxId, text: 'Check relay antenna', scenario: 'normal' });
  assert.equal(created.status, 202, `128-char requestId must be valid: ${created.status} ${created.text}`);
  await waitForTerminal(origin, `/api/requests/${maxId}`, 'max-length request');
  const metricsBefore = await getMetrics(origin);
  assert.deepEqual(metricsBefore, metricsOf(1, 1, 1, 1));
  const eventsBefore = await getEvents(origin);
  for (const body of [
    json({ requestId: maxId, text: '   ', scenario: 'normal' }),
    json({ requestId: maxId, text: 'Check relay antenna', scenario: 'NORMAL' }),
  ]) {
    const res = await postInspection(origin, body);
    assert.equal(res.status, 400, `invalid POST for existing ID: ${res.status} ${res.text}`);
    assert.deepEqual(res.json, { error: 'invalid_request' });
  }
  const wrongType = await postInspection(origin, json({ requestId: maxId, text: 'Check relay antenna', scenario: 'normal' }), 'text/plain');
  assert.equal(wrongType.status, 400);
  assert.deepEqual(wrongType.json, { error: 'invalid_request' });
  assert.deepEqual(await getMetrics(origin), metricsBefore);
  assert.deepEqual(await getEvents(origin), eventsBefore);
});

test('response-lost destroys the socket with no bytes, then a same-ID retry replays the original job', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin, port } = await startServer(t);
  const f = FIXTURES.responseLostRetry;

  const loss = await rawPost(port, { requestId: f.requestId, text: f.text, scenario: f.scenario });
  assert.equal(loss.timedOut, false, 'server kept the connection open instead of destroying it');
  assert.equal(loss.bytes, 0, `server must not write any response bytes on response-lost; received ${JSON.stringify(loss.received)}`);

  const lookup = assertSnapshot(await getJson(origin, `/api/requests/${f.requestId}`), 'request lookup after loss');
  const jobId = lookup.jobId;
  assert.equal(lookup.requestId, f.requestId);
  const afterLoss = await getMetrics(origin);
  assert.equal(afterLoss.logicalInspections, 1);
  assert.equal(afterLoss.submissionAttempts, 1);
  assert.equal(afterLoss.jobsCreated, 1);

  const lossEvents = await getEvents(origin);
  const types = lossEvents.map((e) => e.type);
  const created = lossEvents.find((e) => e.type === 'job-created');
  assert.ok(created, `job-created missing: ${JSON.stringify(lossEvents)}`);
  assert.equal(created.jobId, jobId, 'request lookup must point to the created job');
  assert.equal(lossEvents[0].type, 'submission-attempt');
  assert.equal(lossEvents[0].jobId, null);
  assert.equal(lossEvents[0].scenario, 'response-lost');
  const lostIndex = types.indexOf('response-lost');
  assert.ok(lostIndex > types.indexOf('job-created'), `response-lost must follow job-created: ${types}`);
  const startedIndex = types.indexOf('processing-started');
  if (startedIndex !== -1) assert.ok(startedIndex > lostIndex, `response-lost must precede processing: ${types}`);
  assert.equal(lossEvents[lostIndex].jobId, jobId);

  let retry;
  try {
    retry = await postInspection(origin, { requestId: f.requestId, text: f.retryText, scenario: f.scenario });
  } catch (err) {
    assert.fail(`same-ID retry must receive a reply (response loss happens once per ID): ${err.message}`);
  }
  assert.equal(retry.status, 200, `same-ID normalized retry must replay with 200, got ${retry.status} ${retry.text}`);
  assertSnapshot(retry.json, 'retry reply');
  assert.equal(retry.json.jobId, jobId, 'retry must return the original job, not a replacement');
  assert.equal(retry.json.requestId, f.requestId);

  const final = await waitForTerminal(origin, `/api/requests/${f.requestId}`, 'request lookup');
  const expectedFinal = { jobId, requestId: f.requestId, state: 'completed', result: { summary: f.expectedSummary }, processingAttempts: 1 };
  assert.deepEqual(pickSnapshot(final), expectedFinal);
  assert.deepEqual(pickSnapshot(await getJson(origin, `/api/jobs/${encodeURIComponent(jobId)}`)), expectedFinal);

  assert.deepEqual(await getMetrics(origin), metricsOf(1, 2, 1, 1), 'replay adds one submission attempt only');
  const events = await getEvents(origin);
  assert.ok(events.every((e) => e.requestId === f.requestId), JSON.stringify(events));
  assert.ok(events.every((e) => e.jobId === null || e.jobId === jobId), `no event may reference another job: ${JSON.stringify(events)}`);
  const submissions = events.filter((e) => e.type === 'submission-attempt');
  assert.equal(submissions.length, 2);
  assert.equal(submissions[1].jobId, jobId, 'replay submission-attempt must carry the registered job ID');
  assert.equal(submissions[1].scenario, 'response-lost');
  assert.deepEqual(
    events.filter((e) => e.type !== 'submission-attempt').map((e) => [e.type, e.attempt ?? null]),
    [['job-created', null], ['response-lost', null], ['processing-started', 1], ['processing-completed', 1]],
  );
});

test('reconnect after a lost reply recovers the original job by independent request lookup without another POST', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const f = FIXTURES.responseLostReconnect;

  const loss = await httpPostObservingLoss(origin, { requestId: f.requestId, text: f.text, scenario: f.scenario });
  assert.equal(loss.timedOut, false, 'server kept the connection open instead of destroying it');
  assert.equal(loss.response, null, `client must receive no HTTP response; got ${JSON.stringify(loss.response)}`);
  assert.ok(loss.error, 'client must observe a connection error');

  const observed = [];
  const final = await waitForTerminal(origin, `/api/requests/${f.requestId}`, 'reconnect request lookup', observed);
  const jobId = observed[0].jobId;
  assert.ok(observed.every((s) => s.jobId === jobId && s.requestId === f.requestId), `lookup must keep pointing to one job: ${JSON.stringify(observed)}`);
  const expectedFinal = { jobId, requestId: f.requestId, state: 'completed', result: { summary: f.expectedSummary }, processingAttempts: 1 };
  assert.deepEqual(pickSnapshot(final), expectedFinal);
  assert.deepEqual(pickSnapshot(await getJson(origin, `/api/jobs/${encodeURIComponent(jobId)}`)), expectedFinal);

  assert.deepEqual(await getMetrics(origin), metricsOf(1, 1, 1, 1));
  const events = await getEvents(origin);
  assert.deepEqual(events.map((e) => e.type), ['submission-attempt', 'job-created', 'response-lost', 'processing-started', 'processing-completed']);
  assert.equal(events[0].jobId, null);
  assert.ok(events.slice(1).every((e) => e.jobId === jobId), `recovered job must be the created job: ${JSON.stringify(events)}`);
});

test('overlapping same-ID normalized-match POSTs create exactly one job and replay it', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const f = FIXTURES.concurrentMatch;
  const results = await overlappingPosts(origin, f.texts.map((text) => ({ requestId: f.requestId, text, scenario: f.scenario })));

  const statuses = results.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 202).length, 1, `exactly one POST must create the job: ${statuses}`);
  assert.equal(statuses.filter((s) => s === 200).length, f.texts.length - 1, `the others must replay with 200: ${statuses}`);
  results.forEach((r, i) => assertSnapshot(r.json, `overlapping reply ${i}`));
  const jobId = results.find((r) => r.status === 202).json.jobId;
  assert.ok(results.every((r) => r.json.jobId === jobId && r.json.requestId === f.requestId), `all replies must reference one job: ${JSON.stringify(results.map((r) => r.json))}`);
  const creator = results.find((r) => r.status === 202).json;
  assert.deepEqual(pickSnapshot(creator), { jobId, requestId: f.requestId, state: 'queued', result: null, processingAttempts: 0 });

  const final = await waitForTerminal(origin, `/api/requests/${f.requestId}`, 'request lookup');
  assert.deepEqual(pickSnapshot(final), { jobId, requestId: f.requestId, state: 'completed', result: { summary: f.expectedSummary }, processingAttempts: 1 });
  assert.deepEqual(await getMetrics(origin), metricsOf(1, f.texts.length, 1, 1));

  const events = await getEvents(origin);
  const submissions = events.filter((e) => e.type === 'submission-attempt');
  assert.equal(submissions.length, f.texts.length);
  assert.equal(submissions.filter((e) => e.jobId === null).length, 1, `only the creating POST precedes registration: ${JSON.stringify(submissions)}`);
  assert.equal(submissions.filter((e) => e.jobId === jobId).length, f.texts.length - 1);
  const createdEvents = events.filter((e) => e.type === 'job-created');
  assert.equal(createdEvents.length, 1);
  assert.equal(createdEvents[0].jobId, jobId);
  const nullSubmission = submissions.find((e) => e.jobId === null);
  assert.ok(nullSubmission.seq < createdEvents[0].seq, 'submission-attempt must precede job-created');
  assert.equal(events.filter((e) => e.type === 'processing-started').length, 1);
  assert.ok(events.every((e) => e.jobId === null || e.jobId === jobId), JSON.stringify(events));
});

test('overlapping same-ID POSTs with changed text or scenario get 409 while matches replay one job', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const f = FIXTURES.concurrentMixed;
  const entries = Object.entries(f.groups).flatMap(([group, items]) => items.map((item) => ({ group, payload: { requestId: f.requestId, text: item.text, scenario: item.scenario } })));
  const results = await overlappingPosts(origin, entries.map((e) => e.payload));

  const statuses = results.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 202).length, 1, `exactly one overlapping POST must create the job: ${statuses}`);
  const winnerIndex = statuses.indexOf(202);
  const winner = entries[winnerIndex];
  const jobId = assertSnapshot(results[winnerIndex].json, 'creating reply').jobId;
  results.forEach((r, i) => {
    const label = `${entries[i].group} ${JSON.stringify(entries[i].payload)}`;
    if (entries[i].group === winner.group) {
      assert.ok(r.status === 202 || r.status === 200, `${label}: normalized match must replay, got ${r.status} ${r.text}`);
      assertSnapshot(r.json, label);
      assert.equal(r.json.jobId, jobId, label);
    } else {
      assert.equal(r.status, 409, `${label}: changed payload must conflict, got ${r.status} ${r.text}`);
      assert.deepEqual(r.json, { error: 'request_conflict' }, label);
    }
  });

  const expectedAttempts = winner.payload.scenario === 'processing-unavailable' ? 2 : 1;
  const final = await waitForTerminal(origin, `/api/requests/${f.requestId}`, 'request lookup');
  assert.deepEqual(pickSnapshot(final), {
    jobId,
    requestId: f.requestId,
    state: 'completed',
    result: { summary: f.summaryPrefix + winner.payload.text.trim() },
    processingAttempts: expectedAttempts,
  });
  assert.deepEqual(await getMetrics(origin), metricsOf(1, entries.length, 1, expectedAttempts));
  const events = await getEvents(origin);
  assert.equal(events.filter((e) => e.type === 'submission-attempt').length, entries.length);
  assert.equal(events.filter((e) => e.type === 'submission-attempt' && e.jobId === null).length, 1);
  assert.equal(events.filter((e) => e.type === 'job-created').length, 1);
  assert.equal(events.filter((e) => e.type === 'processing-started').length, expectedAttempts);
  assert.ok(events.every((e) => e.jobId === null || e.jobId === jobId), JSON.stringify(events));
});

test('same-ID POSTs with changed text or scenario return 409 and leave the original job unchanged', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const f = FIXTURES.conflict;
  const created = await postInspection(origin, { requestId: f.requestId, text: f.text, scenario: f.scenario });
  assert.equal(created.status, 202, `${created.status} ${created.text}`);
  const jobId = assertSnapshot(created.json, 'create reply').jobId;

  const early = await postInspection(origin, { requestId: f.requestId, text: f.conflicts[0].text, scenario: f.conflicts[0].scenario });
  assert.equal(early.status, 409, `conflict before completion: ${early.status} ${early.text}`);
  assert.deepEqual(early.json, { error: 'request_conflict' });

  const final = await waitForTerminal(origin, `/api/jobs/${encodeURIComponent(jobId)}`, 'job lookup');
  const expectedFinal = { jobId, requestId: f.requestId, state: 'completed', result: { summary: f.expectedSummary }, processingAttempts: 1 };
  assert.deepEqual(pickSnapshot(final), expectedFinal);
  const metricsBefore = await getMetrics(origin);
  assert.deepEqual(metricsBefore, metricsOf(1, 2, 1, 1));
  const eventsBefore = await getEvents(origin);

  for (const c of f.conflicts) {
    let res;
    try {
      res = await postInspection(origin, { requestId: f.requestId, text: c.text, scenario: c.scenario });
    } catch (err) {
      assert.fail(`${c.label}: conflict must receive a reply, not a dropped connection: ${err.message}`);
    }
    assert.equal(res.status, 409, `${c.label}: expected 409, got ${res.status} ${res.text}`);
    assert.deepEqual(res.json, { error: 'request_conflict' }, c.label);
  }
  assert.deepEqual(pickSnapshot(await getJson(origin, `/api/requests/${f.requestId}`)), expectedFinal, 'conflicts must not change the job');
  assert.deepEqual(await getMetrics(origin), { ...metricsBefore, submissionAttempts: metricsBefore.submissionAttempts + f.conflicts.length });
  const eventsAfter = await getEvents(origin);
  assert.deepEqual(eventsAfter.slice(0, eventsBefore.length), eventsBefore);
  const added = eventsAfter.slice(eventsBefore.length);
  assert.deepEqual(
    added.map((e) => ({ type: e.type, requestId: e.requestId, jobId: e.jobId, scenario: e.scenario })),
    f.conflicts.map((c) => ({ type: 'submission-attempt', requestId: f.requestId, jobId, scenario: c.scenario })),
    'conflicts emit only submission-attempt referencing the registered job',
  );

  const replay = await postInspection(origin, { requestId: f.requestId, text: f.text, scenario: f.scenario });
  assert.equal(replay.status, 200, `identical replay: ${replay.status} ${replay.text}`);
  assert.deepEqual(pickSnapshot(assertSnapshot(replay.json, 'replay')), expectedFinal);
  assert.deepEqual(await getMetrics(origin), metricsOf(1, 2 + f.conflicts.length + 1, 1, 1));
  const total = await getEvents(origin);
  assert.equal(total.length, eventsAfter.length + 1);
  assert.equal(total.at(-1).type, 'submission-attempt');
  assert.equal(total.at(-1).jobId, jobId);
});

test('processing-unavailable waits in retry-wait with null result, then completes on attempt 2 of the same job', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const f = FIXTURES.unavailable;
  const postSentAt = performance.now();
  const created = await postInspection(origin, { requestId: f.requestId, text: f.text, scenario: f.scenario });
  assert.equal(created.status, 202, `${created.status} ${created.text}`);
  const jobId = assertSnapshot(created.json, 'create reply').jobId;
  assert.deepEqual(pickSnapshot(created.json), { jobId, requestId: f.requestId, state: 'queued', result: null, processingAttempts: 0 });

  const polls = [];
  let replay = null;
  const deadline = performance.now() + SETTLE_TIMEOUT_MS;
  while (performance.now() < deadline) {
    const sentAt = performance.now();
    const snap = assertSnapshot(await getJson(origin, `/api/jobs/${encodeURIComponent(jobId)}`), 'poll');
    polls.push({ sentAt, receivedAt: performance.now(), snap });
    if (!replay && snap.state === 'retry-wait') {
      const replaySentAt = performance.now();
      const res = await postInspection(origin, { requestId: f.requestId, text: f.text, scenario: f.scenario });
      replay = { sentAt: replaySentAt, receivedAt: performance.now(), res };
    }
    if (TERMINAL.has(snap.state)) break;
    await delay(POLL_INTERVAL_MS);
  }
  const last = polls.at(-1).snap;
  assert.ok(TERMINAL.has(last.state), `job did not finish within ${SETTLE_TIMEOUT_MS} ms: ${JSON.stringify(last)}`);

  const rank = (s) => {
    if (s.state === 'queued') return 0;
    if (s.state === 'processing') return s.processingAttempts <= 1 ? 1 : 3;
    if (s.state === 'retry-wait') return 2;
    return 4;
  };
  for (let i = 0; i < polls.length; i += 1) {
    const { snap } = polls[i];
    assert.equal(snap.jobId, jobId);
    assert.notEqual(snap.state, 'failed', `scripted scenario must not fail: ${JSON.stringify(snap)}`);
    if (snap.state === 'retry-wait') {
      assert.equal(snap.result, null, `retry-wait must have null result: ${JSON.stringify(snap)}`);
      assert.equal(snap.processingAttempts, 1, `retry-wait must show one attempt: ${JSON.stringify(snap)}`);
    }
    if (i > 0) assert.ok(rank(snap) >= rank(polls[i - 1].snap), `state went backwards: ${JSON.stringify(polls[i - 1].snap)} -> ${JSON.stringify(snap)}`);
  }

  const firstWaitIndex = polls.findIndex((p) => p.snap.state === 'retry-wait');
  assert.ok(firstWaitIndex !== -1, `retry-wait was never observed: ${JSON.stringify(polls.map((p) => p.snap.state))}`);
  // Entry into retry-wait happened after the last poll that still showed an earlier state was sent.
  const entryLowerBound = firstWaitIndex > 0 ? polls[firstWaitIndex - 1].sentAt : postSentAt;
  const earliestRetry = entryLowerBound + f.retryDelayMs - TIMER_TOLERANCE_MS;
  const firstRetry = polls.find((p) => rank(p.snap) >= 3);
  assert.ok(firstRetry, 'attempt 2 was never observed');
  assert.ok(firstRetry.receivedAt >= earliestRetry, `attempt 2 observed ${Math.round(firstRetry.receivedAt - entryLowerBound)} ms after retry-wait entry; must be >= ${f.retryDelayMs} ms`);
  for (const p of polls) {
    if (p.sentAt >= polls[firstWaitIndex].receivedAt && p.receivedAt <= earliestRetry) {
      assert.equal(p.snap.state, 'retry-wait', `job left retry-wait before ${f.retryDelayMs} ms: ${JSON.stringify(p.snap)}`);
    }
  }

  assert.ok(replay, 'replay during retry-wait was not sent');
  assert.equal(replay.res.status, 200, `replay during retry-wait: ${replay.res.status} ${replay.res.text}`);
  assertSnapshot(replay.res.json, 'replay during retry-wait');
  assert.equal(replay.res.json.jobId, jobId);
  if (replay.receivedAt <= earliestRetry) {
    assert.deepEqual(pickSnapshot(replay.res.json), { jobId, requestId: f.requestId, state: 'retry-wait', result: null, processingAttempts: 1 });
  }

  const expectedFinal = { jobId, requestId: f.requestId, state: 'completed', result: { summary: f.expectedSummary }, processingAttempts: 2 };
  assert.deepEqual(pickSnapshot(last), expectedFinal);
  assert.deepEqual(pickSnapshot(await getJson(origin, `/api/requests/${f.requestId}`)), expectedFinal);
  assert.deepEqual(await getMetrics(origin), metricsOf(1, 2, 1, 2), 'one job, two processing attempts, replay adds only a submission');

  const events = await getEvents(origin);
  assert.ok(events.every((e) => e.requestId === f.requestId), JSON.stringify(events));
  assert.deepEqual(
    events.filter((e) => e.type !== 'submission-attempt').map((e) => [e.type, e.jobId, e.attempt ?? null]),
    [
      ['job-created', jobId, null],
      ['processing-started', jobId, 1],
      ['processing-unavailable', jobId, 1],
      ['processing-started', jobId, 2],
      ['processing-completed', jobId, 2],
    ],
  );
  const submissions = events.filter((e) => e.type === 'submission-attempt');
  assert.deepEqual(submissions.map((e) => [e.jobId, e.scenario]), [[null, 'processing-unavailable'], [jobId, 'processing-unavailable']]);
  const unavailableSeq = events.find((e) => e.type === 'processing-unavailable').seq;
  assert.ok(submissions[1].seq > unavailableSeq, 'replay was sent during retry-wait');
});

test('request IDs are case-sensitive and distinct IDs create distinct jobs', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startServer(t);
  const f = FIXTURES.caseSensitiveIds;
  const jobIds = [];
  for (const requestId of f.requestIds) {
    const res = await postInspection(origin, { requestId, text: f.text, scenario: f.scenario });
    assert.equal(res.status, 202, `${requestId}: ${res.status} ${res.text}`);
    assertSnapshot(res.json, requestId);
    assert.equal(res.json.requestId, requestId);
    jobIds.push(res.json.jobId);
  }
  assert.equal(new Set(jobIds).size, f.requestIds.length, `distinct request IDs need distinct jobs: ${jobIds}`);
  for (const [i, requestId] of f.requestIds.entries()) {
    const final = await waitForTerminal(origin, `/api/requests/${requestId}`, requestId);
    assert.deepEqual(pickSnapshot(final), { jobId: jobIds[i], requestId, state: 'completed', result: { summary: f.expectedSummary }, processingAttempts: 1 });
  }
  const unknown = await httpRequest(origin, 'GET', `/api/requests/${f.requestIds[0].toUpperCase()}`);
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.json, { error: 'not_found' });
  const n = f.requestIds.length;
  assert.deepEqual(await getMetrics(origin), metricsOf(n, n, n, n));
});
