const STOP = '900140011';       // Antonplatz (Berlin)
const TOWARDS = '900100003';    // S+U Alexanderplatz
const LINE = 'M4';
const PATH = `/stops/${STOP}/departures` +
  `?direction=${TOWARDS}&duration=90&results=12&remarks=false&tram=true`;
const VBB = `https://v6.vbb.transport.rest${PATH}`;
const BVG = `https://v6.bvg.transport.rest${PATH}`;
const ATTEMPTS = [VBB, VBB, VBB, VBB, BVG];  // first try, 3 retries, then the fallback
const TIMEOUT_MS = 6_000;       // per attempt
const RETRY_PAUSE_MS = 500;
const REFRESH_MS = 30_000;
const MIN_SPIN_MS = 600;        // keep the refresh spinner visible even on fast responses

const $ = (id) => document.getElementById(id);
let departures = [];   // [{ when: Date, delay: seconds|null, direction }]
let lastUpdated = null;
let lastError = null;
let current = null;    // the running load: { ctrl, promise }

// Joins the running load, or with restart cancels it and starts over.
function load(restart = false) {
  if (current && !restart) return current.promise;
  if (current) current.ctrl.abort();
  const run = { ctrl: new AbortController() };
  current = run;
  run.promise = runLoad(run);
  return run.promise;
}

async function runLoad(run) {
  let list = null;
  let error = null;
  try {
    list = await fetchWithRetries(run.ctrl.signal);
  } catch (err) {
    error = err.name === 'AbortError' ? 'Timed out' : 'No connection';
  }
  // Replaced by a newer load: ignore this result and wait for that one instead.
  if (current !== run) return current ? current.promise : undefined;

  current = null;
  lastError = error;
  if (list) {
    departures = list;
    lastUpdated = new Date();
  }
  render();
}

async function fetchWithRetries(signal) {
  let lastErr;
  for (let i = 0; i < ATTEMPTS.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, RETRY_PAUSE_MS));
    if (signal.aborted) break;
    try {
      return await fetchDepartures(ATTEMPTS[i], signal);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function fetchDepartures(url, signal) {
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  signal.addEventListener('abort', abort);
  const t = setTimeout(abort, TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.departures || [];
    return list
      .filter((d) => d.line && d.line.name === LINE && !d.cancelled && (d.when || d.plannedWhen))
      .map((d) => ({
        when: new Date(d.when || d.plannedWhen),
        delay: typeof d.delay === 'number' ? d.delay : null,
        direction: d.direction,
      }))
      .sort((a, b) => a.when - b.when);
  } finally {
    clearTimeout(t);
    signal.removeEventListener('abort', abort);
  }
}

const hhmm = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

function delayText(delay) {
  if (delay === null) return '<span>scheduled</span>';
  const m = Math.round(delay / 60);
  if (m > 0) return `<span class="late">+${m} min late</span>`;
  if (m < 0) return `<span class="ontime">${m} min early</span>`;
  return '<span class="ontime">on time</span>';
}

function minsUntil(date) {
  return Math.floor((date - Date.now()) / 60_000);
}

function render() {
  const now = Date.now();
  // Drop trams that left more than 30s ago.
  const upcoming = departures.filter((d) => d.when - now > -30_000);

  const firstLoad = !lastUpdated && current !== null;
  $('spinner').hidden = !firstLoad;
  $('next-min').hidden = firstLoad;

  if (upcoming.length === 0) {
    $('next-min').textContent = '–';
    $('next-info').textContent = lastUpdated ? 'No M4 in the next 90 min'
      : firstLoad ? 'Loading…' : 'Could not load tram times';
    $('later').innerHTML = '';
  } else {
    const [first, ...rest] = upcoming;
    const m = minsUntil(first.when);
    $('next-min').innerHTML = m <= 0 ? 'now' : `${m}<small>min</small>`;
    $('next-info').innerHTML = `${hhmm(first.when)} · ${delayText(first.delay)}`;
    $('later').innerHTML = rest.slice(0, 3).map((d) => {
      const mm = minsUntil(d.when);
      return `<li><span>${mm <= 0 ? 'now' : mm + ' min'}</span>` +
             `<span class="t">${hhmm(d.when)} · ${delayText(d.delay)}</span></li>`;
    }).join('');
  }

  const s = $('status');
  if (lastError) {
    s.className = 'status error';
    s.textContent = lastUpdated ? `${lastError} · last update ${hhmm(lastUpdated)}` : `${lastError}, retrying…`;
  } else {
    s.className = 'status';
    s.textContent = lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString('de-DE')}` : '';
  }
}

let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  const btn = $('refresh');
  btn.setAttribute('aria-busy', 'true');
  $('refresh-label').textContent = 'Loading…';
  await Promise.all([load(), new Promise((r) => setTimeout(r, MIN_SPIN_MS))]);
  btn.removeAttribute('aria-busy');
  $('refresh-label').textContent = 'Refresh';
  refreshing = false;
}

$('refresh').addEventListener('click', refresh);
// iOS Safari only applies :active styles when a touch listener exists.
$('refresh').addEventListener('touchstart', () => {}, { passive: true });
document.addEventListener('visibilitychange', () => {
  // A request from before the app was suspended is probably dead, so start over.
  if (document.visibilityState === 'visible') load(true);
});
window.addEventListener('online', () => load(true));

setInterval(render, 1000);
setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS);
load();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
