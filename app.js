const ANTON = { id: '900140011', name: 'Antonplatz' };
const ALEX = { id: '900100003', name: 'Alexanderplatz' };
const ROUTES = {
  toAlex: { from: ANTON, to: ALEX },
  toAnton: { from: ALEX, to: ANTON },
};
const ROUTE_KEY = 'm4-route';
const LINE = 'M4';
const VBB = 'https://v6.vbb.transport.rest';
const BVG = 'https://v6.bvg.transport.rest';
const ATTEMPTS = [VBB, VBB, VBB, VBB, BVG];  // first try, 3 retries, then the fallback
const TIMEOUT_MS = 6_000;       // per attempt
const RETRY_PAUSE_MS = 500;
const REFRESH_MS = 30_000;
const MIN_SPIN_MS = 600;        // keep the refresh spinner visible even on fast responses
const CHECK_MS = 1_500;         // how long the checkmark shows after a refresh

const $ = (id) => document.getElementById(id);
let route = savedRoute();
let departures = [];   // [{ when: Date, delay: seconds|null, direction }]
let lastUpdated = null;
let lastError = null;
let current = null;    // the running load: { ctrl, promise }

function savedRoute() {
  try {
    if (localStorage.getItem(ROUTE_KEY) === 'toAnton') return 'toAnton';
  } catch { /* storage unavailable */ }
  return 'toAlex';
}

function departuresUrl(host) {
  const { from, to } = ROUTES[route];
  return `${host}/stops/${from.id}/departures` +
    `?direction=${to.id}&duration=90&results=12&remarks=false&tram=true`;
}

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
      return await fetchDepartures(departuresUrl(ATTEMPTS[i]), signal);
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

function renderRoute() {
  const { from, to } = ROUTES[route];
  $('from').textContent = from.name;
  $('to').textContent = `→ ${to.name}`;
  $('swap').setAttribute('aria-label', `Switch direction to ${from.name}`);
  document.title = `M4 → ${to.name}`;
}

function swapRoute() {
  route = route === 'toAlex' ? 'toAnton' : 'toAlex';
  try { localStorage.setItem(ROUTE_KEY, route); } catch { /* storage unavailable */ }
  // Never show the other direction's times under the new heading.
  departures = [];
  lastUpdated = null;
  lastError = null;
  load(true);
  renderRoute();
  render();
}

let refreshing = false;
let checkTimer = null;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  const btn = $('refresh');
  clearTimeout(checkTimer);
  btn.classList.remove('done');
  btn.setAttribute('aria-busy', 'true');
  $('refresh-label').textContent = 'Loading…';
  await Promise.all([load(), new Promise((r) => setTimeout(r, MIN_SPIN_MS))]);
  btn.removeAttribute('aria-busy');
  refreshing = false;
  if (lastError) {
    $('refresh-label').textContent = 'Refresh';
    return;
  }
  btn.classList.add('done');
  $('refresh-label').textContent = 'Updated';
  checkTimer = setTimeout(() => {
    btn.classList.remove('done');
    $('refresh-label').textContent = 'Refresh';
  }, CHECK_MS);
}

$('refresh').addEventListener('click', refresh);
$('swap').addEventListener('click', swapRoute);
// iOS Safari only applies :active styles when a touch listener exists.
for (const id of ['refresh', 'swap']) $(id).addEventListener('touchstart', () => {}, { passive: true });
document.addEventListener('visibilitychange', () => {
  // A request from before the app was suspended is probably dead, so start over.
  if (document.visibilityState === 'visible') load(true);
});
window.addEventListener('online', () => load(true));

setInterval(render, 1000);
setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS);
renderRoute();
load();

if ('serviceWorker' in navigator) {
  // When an updated service worker takes over, reload once so the whole page
  // comes from the new version (skipped on first install).
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
}
