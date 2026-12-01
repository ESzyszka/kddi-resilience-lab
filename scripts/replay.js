import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createInspectionServer } from '../server.js';

const scenarios = ['normal', 'response-lost', 'processing-unavailable'];
const [scenario = 'normal', flag, expected = 'baseline', ...extra] = process.argv.slice(2);
if (!scenarios.includes(scenario) || (flag !== undefined && (flag !== '--expect' || process.argv.length !== 5)) ||
    !['baseline', 'corrected'].includes(expected) || extra.length) {
  console.error('Usage: npm run replay -- <normal|response-lost|processing-unavailable> [--expect <baseline|corrected>]');
  process.exit(2);
}

function exchange(base, path, payload) {
  return new Promise((resolve, reject) => {
    const data = payload && JSON.stringify(payload);
    let headersReceived = false;
    const outgoing = request(new URL(path, base), {
      agent: false,
      method: data ? 'POST' : 'GET',
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (incoming) => {
      headersReceived = true;
      incoming.setEncoding('utf8');
      let body = '';
      incoming.on('data', (chunk) => { body += chunk; });
      incoming.on('error', reject);
      incoming.on('end', () => {
        try {
          resolve({ status: incoming.statusCode, body: JSON.parse(body) });
        } catch (error) {
          reject(error);
        }
      });
    });
    outgoing.on('error', (error) => {
      if (error.code === 'ECONNRESET' && !headersReceived) resolve({ response: 'none', error: error.code });
      else reject(error);
    });
    outgoing.setTimeout(3_000, () => outgoing.destroy(new Error('HTTP exchange timed out')));
    outgoing.end(data);
  });
}

function report(label, value) {
  console.log(label, JSON.stringify(value));
}

async function until(read, condition, label) {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    const value = await read();
    if (condition(value)) return value;
    await delay(20);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function replay(base) {
  const post = (payload) => exchange(base, '/api/inspections', payload);
  async function get(path) {
    const response = await exchange(base, path);
    assert.equal(response.status, 200, path);
    return response.body;
  }
  const payload = { requestId: `inspection-${scenario}`, text: '  Check relay antenna  ', scenario };
  const requestPath = `/api/requests/${payload.requestId}`;
  const initialMetrics = { logicalInspections: 0, submissionAttempts: 0, jobsCreated: 0, processingAttempts: 0 };
  assert.deepEqual(await get('/api/metrics'), initialMetrics);
  assert.deepEqual(await get('/api/events'), []);
  report('Replay', { scenario, expected, requestId: payload.requestId });

  const submission = await post(payload);
  report('Initial POST', submission);
  let firstJob;
  let jobIds;
  if (scenario === 'response-lost') {
    assert.deepEqual(submission, { response: 'none', error: 'ECONNRESET' });
    firstJob = await get(requestPath);
    report('Request lookup after lost response', firstJob);
    assert.equal(firstJob.requestId, payload.requestId);

    const repeated = await post(payload);
    report('Same-ID POST', repeated);
    assert.equal(repeated.status, expected === 'baseline' ? 202 : 200);
    assert.equal(repeated.body.requestId, payload.requestId);
    if (expected === 'baseline') assert.notEqual(repeated.body.jobId, firstJob.jobId);
    else assert.equal(repeated.body.jobId, firstJob.jobId);
    jobIds = [...new Set([firstJob.jobId, repeated.body.jobId])];
  } else {
    assert.equal(submission.status, 202);
    firstJob = submission.body;
    assert.deepEqual(firstJob, {
      jobId: firstJob.jobId, requestId: payload.requestId, state: 'queued', result: null, processingAttempts: 0,
    });
    jobIds = [firstJob.jobId];
  }

  const waitForJob = (id, state) => until(
    () => get(`/api/jobs/${id}`),
    (job) => job.state === state,
    `${id} to enter ${state}`,
  );
  if (scenario === 'processing-unavailable') {
    const retryWait = await waitForJob(firstJob.jobId, 'retry-wait');
    assert.deepEqual(retryWait, { ...firstJob, state: 'retry-wait', processingAttempts: 1 });
    report('Observed retry wait', retryWait);
  }
  const attempts = scenario === 'processing-unavailable' ? 2 : 1;
  for (const jobId of jobIds) {
    const completed = await waitForJob(jobId, 'completed');
    assert.deepEqual(completed, {
      jobId, requestId: payload.requestId, state: 'completed',
      result: { summary: 'Inspection reviewed: Check relay antenna' }, processingAttempts: attempts,
    });
    report('Completed job', completed);
  }
  const recovered = await get(requestPath);
  assert.equal(recovered.jobId, firstJob.jobId);
  report('Final request lookup', recovered);
  const metrics = await get('/api/metrics');
  report('Final counters', metrics);
  assert.deepEqual(metrics, {
    logicalInspections: 1,
    submissionAttempts: scenario === 'response-lost' ? 2 : 1,
    jobsCreated: jobIds.length,
    processingAttempts: attempts * jobIds.length,
  });
  const events = await get('/api/events');
  assert.deepEqual(events.map(({ seq }) => seq), Array.from(events, (_, i) => i + 1));
  const timeline = events.map(({ type }) => type);
  assert.deepEqual(timeline.slice(0, 2), ['submission-attempt', 'job-created']);
  if (scenario === 'response-lost') {
    assert.equal(timeline[2], 'response-lost');
    assert.equal(timeline.filter((type) => type === 'response-lost').length, 1);
    const submissions = events.filter((event) => event.type === 'submission-attempt');
    assert.equal(submissions.length, 2);
    assert.equal(submissions[1].jobId, firstJob.jobId);
  }
  for (const jobId of jobIds) {
    const workerEvents = events
      .filter((event) => event.jobId === jobId && event.type.startsWith('processing-'))
      .map(({ type, attempt, retryDelayMs }) => [type, attempt, retryDelayMs ?? null]);
    assert.deepEqual(workerEvents, attempts === 2
      ? [['processing-started', 1, null], ['processing-unavailable', 1, 1000], ['processing-started', 2, null], ['processing-completed', 2, null]]
      : [['processing-started', 1, null], ['processing-completed', 1, null]]);
  }
  for (const event of events) report('Event', event);
  report('Verified', { scenario, expected });
}

const server = createInspectionServer();
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await replay(`http://127.0.0.1:${server.address().port}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
}
