const storageKey = 'kddi.active-inspection';
const maxSubmissionAttempts = 2;
const terminalStates = new Set(['completed', 'failed']);
const metricNames = ['logicalInspections', 'submissionAttempts', 'jobsCreated', 'processingAttempts'];
const element = (id) => document.getElementById(id);
const form = element('inspection-form');
const submitButton = form.querySelector('button');
let active = loadInspection();
let job = null;
let working = false;
let networkInterrupted = false;
let notice = active ? 'Looking up the saved request ID…' : 'Waiting for an inspection.';
let renderedEvents = '';

function loadInspection() {
  try {
    return JSON.parse(localStorage.getItem(storageKey));
  } catch {
    return null;
  }
}

function saveInspection(inspection) {
  localStorage.setItem(storageKey, JSON.stringify(inspection));
}

function resolveSubmission() {
  if (active.resolved) return;
  active = { ...active, resolved: true };
  saveInspection(active);
}

function setText(id, value) {
  const target = element(id);
  if (target.textContent !== String(value)) target.textContent = value;
}

function renderInspection() {
  submitButton.disabled = working;
  setText('request-id', active?.payload.requestId ?? 'Not submitted');
  setText('job-id', job?.jobId ?? 'Not observed');
  setText('job-status', job?.state ?? 'No job');
  element('job-status').dataset.state = job?.state ?? '';
  setText('job-attempts', job?.processingAttempts ?? '—');
  setText('recovery-status', notice);
  setText('summary', job?.result?.summary ?? '');
  element('summary').hidden = !job?.result;
}

function renderTelemetry(metrics, events) {
  for (const name of metricNames) setText(name, metrics[name]);
  const serialized = JSON.stringify(events);
  if (serialized === renderedEvents) return;
  renderedEvents = serialized;
  const rows = events.map((event) => {
    const row = document.createElement('tr');
    const detail = [
      event.scenario,
      event.state,
      event.attempt && `attempt ${event.attempt}`,
      event.retryDelayMs && `retry in ${event.retryDelayMs} ms`,
    ].filter(Boolean).join(' · ');
    for (const value of [event.seq, event.type, event.requestId, event.jobId ?? '—', detail]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  element('events').replaceChildren(...rows);
  element('no-events').hidden = events.length !== 0;
  element('event-table').hidden = events.length === 0;
}

function fetchLocal(path, options) {
  return fetch(path, { ...options, signal: AbortSignal.timeout(2_000) });
}

async function lookupRequest() {
  const response = await fetchLocal(`/api/requests/${encodeURIComponent(active.payload.requestId)}`);
  if (response.status === 404) return false;
  if (!response.ok) throw new Error('Lookup failed');
  job = await response.json();
  resolveSubmission();
  notice = `Recovered ${job.jobId} by request ID.`;
  return true;
}

async function postInspection(demonstrateLostReply = false) {
  while (active.submissionAttempts < maxSubmissionAttempts) {
    const next = { ...active, submissionAttempts: active.submissionAttempts + 1 };
    saveInspection(next);
    active = next;
    let response;
    try {
      response = await fetchLocal('/api/inspections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(active.payload),
      });
      if (response.ok) job = await response.json();
    } catch {
      notice = 'No submission reply received. Checking the saved request ID.';
      // Baseline demonstration: one immediate same-ID retry exposes duplicate jobs.
      if (demonstrateLostReply && active.payload.scenario === 'response-lost' && active.submissionAttempts === 1) {
        notice = 'Reply lost. Retrying once with the same request ID…';
        renderInspection();
        continue;
      }
      if (await lookupRequest()) return;
      continue;
    }
    if (response.ok) {
      resolveSubmission();
      notice = active.submissionAttempts === 1
        ? 'Submission acknowledged.'
        : 'Retry acknowledged with the same request ID.';
      return;
    }
    resolveSubmission();
    notice = `Submission rejected (HTTP ${response.status}).`;
    return;
  }
  notice = 'No job confirmed. Waiting to recover the saved request ID; no more submission retries.';
}

async function recover() {
  if (working || !active) return;
  working = true;
  renderInspection();
  try {
    if (!(await lookupRequest())) {
      job = null;
      notice = 'The server has no job for the saved request ID.';
      if (!active.resolved && active.submissionAttempts < maxSubmissionAttempts) await postInspection();
    }
  } catch {
    notice = 'Recovery is waiting for the local server.';
  } finally {
    working = false;
    renderInspection();
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (working) return;
  const text = element('inspection-text').value.trim();
  if (!text) {
    notice = 'Enter inspection notes before submitting.';
    renderInspection();
    return;
  }
  working = true;
  try {
    const record = {
      payload: {
        requestId: crypto.randomUUID(),
        text,
        scenario: element('scenario').value,
      },
      submissionAttempts: 0,
    };
    saveInspection(record);
    active = record;
    job = null;
    notice = 'Submitting inspection…';
    renderInspection();
    await postInspection(true);
  } catch {
    notice = 'Submission not confirmed. Recovery will check the saved request ID.';
  } finally {
    working = false;
    renderInspection();
  }
});

async function refresh() {
  const tracked = active?.payload.requestId;
  const observedJob = job;
  try {
    const [metricsResponse, eventsResponse] = await Promise.all([
      fetchLocal('/api/metrics'),
      fetchLocal('/api/events'),
    ]);
    if (!metricsResponse.ok || !eventsResponse.ok) throw new Error('Telemetry unavailable');
    renderTelemetry(await metricsResponse.json(), await eventsResponse.json());
    setText('connection-status', 'Connected to the local server.');
    if (!working && tracked && tracked === active.payload.requestId && observedJob === job) {
      if (!job || networkInterrupted) {
        networkInterrupted = false;
        await recover();
      } else if (!terminalStates.has(job.state)) {
        const response = await fetchLocal(`/api/jobs/${encodeURIComponent(job.jobId)}`);
        const nextJob = response.ok ? await response.json() : null;
        if (!working && tracked === active?.payload.requestId && observedJob === job) {
          if (nextJob) {
            job = nextJob;
            renderInspection();
          } else if (response.status === 404) {
            await recover();
          }
        }
      }
    }
  } catch {
    networkInterrupted = true;
    setText('connection-status', 'Local server not reachable. Reconnecting automatically.');
  } finally {
    setTimeout(refresh, 150);
  }
}

if (active) {
  element('inspection-text').value = active.payload.text;
  element('scenario').value = active.payload.scenario;
  void recover();
}
renderInspection();
void refresh();
window.addEventListener('online', () => void recover());
