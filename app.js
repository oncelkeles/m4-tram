const STOP = '900140011';       // Antonplatz (Berlin)
const TOWARDS = '900100003';    // S+U Alexanderplatz
const LINE = 'M4';
const API = `https://v6.vbb.transport.rest/stops/${STOP}/departures` +
  `?direction=${TOWARDS}&duration=90&results=12&remarks=false&tram=true`;
const REFRESH_MS = 30_000;
const MIN_SPIN_MS = 600;        // keep the refresh spinner visible even on fast responses

const $ = (id) => document.getElementById(id);
let departures = [];   // [{ when: Date, delay: seconds|null, direction }]
let lastUpdated = null;
let lastError = null;
let inFlight = null;    // promise of the running request, if any

function load() {
  if (!inFlight) inFlight = fetchDepartures();
  return inFlight;
}

async function fetchDepartures() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch(API, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(t);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.departures || [];
    departures = list
      .filter((d) => d.line && d.line.name === LINE && !d.cancelled && (d.when || d.plannedWhen))
      .map((d) => ({
        when: new Date(d.when || d.plannedWhen),
        delay: typeof d.delay === 'number' ? d.delay : null,
        direction: d.direction,
      }))
      .sort((a, b) => a.when - b.when);
    lastUpdated = new Date();
    lastError = null;
  } catch (err) {
    lastError = err.name === 'AbortError' ? 'Timed out' : 'No connection';
  } finally {
    inFlight = null;
    render();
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

  const firstLoad = !lastUpdated && inFlight !== null;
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
  if (document.visibilityState === 'visible') load();
});
window.addEventListener('online', load);

setInterval(render, 1000);
setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS);
load();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
