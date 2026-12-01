import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const scenarios = new Set(['normal', 'response-lost', 'processing-unavailable']);
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
]);
const retryDelayMs = 1_000;
const unavailable = Symbol('processing-unavailable');

function json(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

async function readInspection(request) {
  if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    request.resume();
    return null;
  }
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)));
    if (!body || typeof body !== 'object' || Object.keys(body).length !== 3) return null;
    const { requestId, text, scenario } = body;
    if (typeof requestId !== 'string' || requestId.length < 1 || requestId.length > 128 ||
        /[^A-Za-z0-9_-]/.test(requestId) || typeof text !== 'string' || !scenarios.has(scenario)) {
      return null;
    }
    const normalized = text.trim();
    return normalized ? { requestId, text: normalized, scenario } : null;
  } catch {
    return null;
  }
}

function summarize(job) {
  if (job.scenario === 'processing-unavailable' && job.processingAttempts === 1) throw unavailable;
  return { summary: `Inspection reviewed: ${job.text}` };
}

function snapshot({ jobId, requestId, state, result, processingAttempts }) {
  return { jobId, requestId, state, result, processingAttempts };
}

function decodeId(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

export function createInspectionServer() {
  const jobs = new Map();
  const firstJobByRequest = new Map();
  const droppedResponses = new Set();
  const events = [];
  const metrics = { logicalInspections: 0, submissionAttempts: 0, jobsCreated: 0, processingAttempts: 0 };
  const timers = new Set();

  function emit(type, requestId, jobId, fields) {
    events.push({ seq: events.length + 1, type, requestId, jobId, ...fields });
  }

  function schedule(callback, delayMs) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      callback();
    }, delayMs);
    timers.add(timer);
  }

  function transition(job, type, state, fields = {}) {
    job.state = state;
    emit(type, job.requestId, job.jobId, { state, ...fields });
  }

  function startProcessing(job) {
    const attempt = ++job.processingAttempts;
    metrics.processingAttempts++;
    transition(job, 'processing-started', 'processing', { attempt });
    schedule(() => {
      try {
        job.result = summarize(job);
        transition(job, 'processing-completed', 'completed', { attempt });
      } catch (error) {
        if (error !== unavailable || attempt !== 1) {
          transition(job, 'processing-failed', 'failed', { attempt });
          return;
        }
        transition(job, 'processing-unavailable', 'retry-wait', { attempt, retryDelayMs });
        const retryAt = performance.now() + retryDelayMs;
        function retry() {
          // Node may wake a timer early because of rounding; never shorten the wait.
          const remaining = retryAt - performance.now();
          if (remaining <= 0) startProcessing(job);
          else schedule(retry, Math.ceil(remaining));
        }
        schedule(retry, retryDelayMs);
      }
    }, 300);
  }

  function acceptInspection(request, response, inspection) {
    const { requestId, scenario } = inspection;
    const firstJob = firstJobByRequest.get(requestId);
    metrics.submissionAttempts++;
    emit('submission-attempt', requestId, firstJob?.jobId ?? null, { scenario });
    if (firstJob) {
      // Text is already trimmed by readInspection, so this compares normalized payloads.
      if (firstJob.text === inspection.text && firstJob.scenario === scenario) json(response, 200, snapshot(firstJob));
      else json(response, 409, { error: 'request_conflict' });
      return;
    }
    metrics.logicalInspections++;

    const job = {
      ...inspection,
      jobId: `job-${++metrics.jobsCreated}`,
      state: 'queued',
      result: null,
      processingAttempts: 0,
    };
    jobs.set(job.jobId, job);
    firstJobByRequest.set(requestId, job);
    emit('job-created', requestId, job.jobId, { state: job.state });

    if (scenario === 'response-lost' && !droppedResponses.has(requestId)) {
      droppedResponses.add(requestId);
      emit('response-lost', requestId, job.jobId, { state: job.state });
      request.socket.destroy();
    } else {
      json(response, 202, snapshot(job));
    }
    schedule(() => startProcessing(job), 250);
  }

  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, 'http://127.0.0.1');
      if (request.method === 'POST' && pathname === '/api/inspections') {
        const inspection = await readInspection(request);
        if (inspection) acceptInspection(request, response, inspection);
        else if (!response.destroyed) json(response, 400, { error: 'invalid_request' });
        return;
      }
      if (request.method === 'GET') {
        if (pathname === '/api/metrics') return json(response, 200, metrics);
        if (pathname === '/api/events') return json(response, 200, events);
        const lookup = /^\/api\/(jobs|requests)\/([^/]+)$/.exec(pathname);
        if (lookup) {
          const index = lookup[1] === 'jobs' ? jobs : firstJobByRequest;
          const job = index.get(decodeId(lookup[2]));
          if (job) return json(response, 200, snapshot(job));
        }
        const asset = assets.get(pathname);
        if (asset) {
          const [file, type] = asset;
          const content = await readFile(new URL(`./public/${file}`, import.meta.url));
          response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
          return response.end(content);
        }
      }
      json(response, 404, { error: 'not_found' });
    } catch {
      if (!response.destroyed && !response.headersSent) json(response, 500, { error: 'internal_error' });
      else response.destroy();
    }
  });
  // A fresh socket per request keeps Chromium from silently resending a POST on a stale reused socket.
  server.maxRequestsPerSocket = 1;
  server.on('close', () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createInspectionServer();
  server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
    console.log(`Listening on http://127.0.0.1:${server.address().port}`);
  });
}
