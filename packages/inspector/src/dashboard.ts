// traits-ignore-file effect-native-apis-only: The exported strings are a browser dashboard client, not a repo script or CLI entry point.
const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** The inspector dashboard shell, served at `/`. */
export const dashboardHtml = (title = "Arona Inspector"): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="/assets/inspector.css">
</head>
<body>
  <header class="topbar">
    <div>
      <h1>${escapeHtml(title)}</h1>
      <p class="subtitle">Sentry for chat UI · redacted payloads · bounded memory</p>
    </div>
    <div class="controls">
      <label>Window
        <select id="window">
          <option value="900000">15 minutes</option>
          <option value="3600000" selected>1 hour</option>
          <option value="21600000">6 hours</option>
          <option value="86400000">24 hours</option>
        </select>
      </label>
      <button id="refresh" type="button">Refresh</button>
    </div>
  </header>

  <main>
    <p id="status" class="status" role="status" aria-live="polite"></p>

    <section id="kpis" class="kpis" aria-label="Key metrics"></section>

    <div class="grid">
      <section class="panel">
        <h2>Recent sessions</h2>
        <div id="sessions" class="table-wrap"></div>
      </section>
      <section class="panel">
        <h2>Error groups</h2>
        <div id="errors" class="table-wrap"></div>
      </section>
    </div>

    <section class="panel">
      <h2 id="timeline-title">Interaction timeline</h2>
      <p class="empty" id="timeline-empty">Select a session to see its events.</p>
      <ol id="timeline" class="timeline"></ol>
    </section>

    <section class="panel">
      <h2>Alerts</h2>
      <ul id="alerts" class="alerts"></ul>
    </section>
  </main>

  <dialog id="payload-dialog" class="payload-dialog">
    <form method="dialog">
      <div class="payload-head">
        <h2>Replay payload</h2>
        <button id="payload-close" type="submit" value="close">Close</button>
      </div>
      <pre id="payload"></pre>
    </form>
  </dialog>

  <script src="/assets/inspector.js" defer></script>
</body>
</html>`;

/** The dashboard stylesheet, served at `/assets/inspector.css`. */
export const dashboardCss = `:root {
  color-scheme: dark;
  --bg: #0b1020;
  --panel: #141b31;
  --panel-2: #1b2440;
  --text: #e8edf9;
  --muted: #93a0bf;
  --line: #263154;
  --accent: #7aa2ff;
  --good: #55d6a0;
  --bad: #ff7b89;
  --warn: #ffc266;
  --radius: 12px;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: radial-gradient(1200px 600px at 20% -10%, #1a2a55 0%, var(--bg) 55%);
  color: var(--text);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  min-height: 100vh;
}

.topbar {
  align-items: center;
  border-bottom: 1px solid var(--line);
  display: flex;
  gap: 24px;
  justify-content: space-between;
  padding: 22px clamp(18px, 4vw, 44px);
}

h1 { font-size: 22px; letter-spacing: -0.02em; margin: 0; }
h2 { font-size: 15px; letter-spacing: 0.02em; margin: 0 0 12px; text-transform: uppercase; color: var(--muted); }
.subtitle { color: var(--muted); margin: 3px 0 0; }

.controls { align-items: center; display: flex; gap: 12px; }
.controls label { color: var(--muted); display: flex; align-items: center; gap: 8px; font-size: 13px; }

select, button {
  background: var(--panel-2);
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--text);
  font: inherit;
  padding: 7px 10px;
}

button { cursor: pointer; }
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { cursor: wait; opacity: 0.6; }

main { display: grid; gap: 18px; padding: 22px clamp(18px, 4vw, 44px) 56px; }

.status { color: var(--muted); font-size: 13px; margin: 0; min-height: 20px; }
.status.error { color: var(--bad); }

.kpis { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }

.kpi { background: linear-gradient(180deg, var(--panel-2), var(--panel)); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px; }
.kpi-label { color: var(--muted); display: block; font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; }
.kpi-value { display: block; font-size: 26px; font-variant-numeric: tabular-nums; margin-top: 6px; }

.grid { display: grid; gap: 18px; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); }
.panel { background: color-mix(in srgb, var(--panel) 92%, transparent); border: 1px solid var(--line); border-radius: var(--radius); padding: 18px; min-width: 0; }
.table-wrap { overflow-x: auto; }

table { border-collapse: collapse; font-size: 13px; width: 100%; }
th, td { border-bottom: 1px solid var(--line); padding: 9px 8px; text-align: left; vertical-align: top; }
th { color: var(--muted); font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; }
tr:last-child td { border-bottom: 0; }
td.bad { color: var(--bad); }

.link { background: none; border: 0; color: var(--accent); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; padding: 0; text-align: left; }
.link:hover { text-decoration: underline; }

.empty { color: var(--muted); font-size: 13px; margin: 0; padding: 10px 0; }

.timeline { display: grid; gap: 8px; list-style: none; margin: 0; padding: 0; }
.event-button { background: var(--panel-2); border: 1px solid var(--line); border-radius: 10px; display: block; padding: 11px 12px; text-align: left; width: 100%; }
.event-button:hover { border-color: var(--accent); }
.event-top { align-items: center; display: flex; flex-wrap: wrap; gap: 10px; }
.time { color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.label { flex: 1; font-weight: 500; min-width: 120px; }
.duration { color: var(--muted); font-variant-numeric: tabular-nums; }
.event-detail { color: var(--muted); font-size: 12px; margin: 6px 0 0; }

.kind { border: 1px solid var(--line); border-radius: 999px; font-size: 11px; letter-spacing: 0.05em; padding: 1px 8px; text-transform: uppercase; }
.kind-error { border-color: var(--bad); color: var(--bad); }
.kind-interaction { border-color: var(--accent); color: var(--accent); }
.kind-render, .kind-edit { border-color: var(--good); color: var(--good); }
.kind-latency { border-color: var(--warn); color: var(--warn); }

.alerts { display: grid; gap: 8px; list-style: none; margin: 0; padding: 0; }
.alert { border: 1px solid var(--line); border-left: 3px solid var(--warn); border-radius: 8px; display: flex; flex-wrap: wrap; gap: 10px; padding: 10px 12px; }
.alert.critical { border-left-color: var(--bad); }
.alert .time { margin-left: auto; }

.payload-dialog { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; color: var(--text); max-width: min(900px, 92vw); padding: 18px; width: 100%; }
.payload-dialog::backdrop { background: rgba(0, 0, 0, 0.65); }
.payload-head { align-items: center; display: flex; justify-content: space-between; }
.payload-head h2 { margin: 0; }
pre { background: var(--bg); border: 1px solid var(--line); border-radius: 10px; max-height: 60vh; overflow: auto; padding: 14px; white-space: pre-wrap; word-break: break-word; }

@media (max-width: 640px) {
  .topbar { align-items: flex-start; flex-direction: column; }
  .controls { width: 100%; }
}
`;

/** The dashboard client, served at `/assets/inspector.js`. */
export const dashboardJs = `'use strict';

const state = { windowMs: 3600000, sessionId: null };
const $ = (id) => document.getElementById(id);

const formatTime = (ms) => new Date(ms).toLocaleString();
const formatDuration = (ms) =>
  ms === undefined ? '-' : ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : ms.toFixed(1) + 'ms';

const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined && text !== null) element.textContent = String(text);
  if (className) element.className = className;
  return element;
};

const setStatus = (message, failed) => {
  const element = $('status');
  element.textContent = message || '';
  element.className = failed ? 'status error' : 'status';
};

const getJson = async (path) => {
  const response = await fetch(path, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(response.status + ' ' + response.statusText);
  return response.json();
};

const renderKpis = (overview) => {
  const stats = overview.stats;
  const latency = overview.latency;
  const items = [
    ['Events', stats.total],
    ['Sessions', stats.sessions],
    ['Errors', stats.errors],
    ['p50', formatDuration(latency.p50)],
    ['p95', formatDuration(latency.p95)]
  ];
  const root = $('kpis');
  root.replaceChildren(
    ...items.map(([label, value]) => {
      const card = node('div', undefined, 'kpi');
      card.append(node('span', label, 'kpi-label'), node('strong', value, 'kpi-value'));
      return card;
    })
  );
};

const renderSessions = (page) => {
  const root = $('sessions');
  root.replaceChildren();
  if (page.items.length === 0) {
    root.append(node('p', 'No sessions in this window.', 'empty'));
    return;
  }
  const table = node('table');
  const head = node('thead');
  const headRow = node('tr');
  ['Session', 'Component', 'Events', 'Errors', 'Last seen'].forEach((label) =>
    headRow.append(node('th', label))
  );
  head.append(headRow);
  table.append(head);
  const body = node('tbody');
  for (const session of page.items) {
    const row = node('tr');
    const cell = node('td');
    const button = node('button', session.sessionId.slice(0, 14), 'link');
    button.type = 'button';
    button.title = session.sessionId;
    button.addEventListener('click', () => {
      selectSession(session.sessionId).catch((error) => setStatus(String(error), true));
    });
    cell.append(button);
    row.append(
      cell,
      node('td', session.component || '-'),
      node('td', session.eventCount),
      node('td', session.errorCount, session.errorCount > 0 ? 'bad' : ''),
      node('td', formatTime(session.lastEventAt))
    );
    body.append(row);
  }
  table.append(body);
  root.append(table);
};

const renderErrors = (groups) => {
  const root = $('errors');
  root.replaceChildren();
  if (groups.length === 0) {
    root.append(node('p', 'No error groups in this window.', 'empty'));
    return;
  }
  const table = node('table');
  const head = node('thead');
  const headRow = node('tr');
  ['Code', 'Count', 'Sessions', 'Last seen', 'Sample'].forEach((label) =>
    headRow.append(node('th', label))
  );
  head.append(headRow);
  table.append(head);
  const body = node('tbody');
  for (const group of groups) {
    const row = node('tr');
    const sample = node('button', 'payload', 'link');
    sample.type = 'button';
    sample.addEventListener('click', () => {
      showPayload(group.sampleEventId).catch((error) => setStatus(String(error), true));
    });
    const sampleCell = node('td');
    sampleCell.append(sample);
    row.append(
      node('td', group.code),
      node('td', group.count),
      node('td', group.sessions),
      node('td', formatTime(group.lastSeen)),
      sampleCell
    );
    body.append(row);
  }
  table.append(body);
  root.append(table);
};

const renderAlerts = (alerts) => {
  const root = $('alerts');
  root.replaceChildren();
  if (alerts.length === 0) {
    root.append(node('li', 'No alerts fired.', 'empty'));
    return;
  }
  for (const alert of alerts) {
    const item = node('li', undefined, 'alert ' + alert.severity);
    item.append(
      node('strong', alert.ruleId),
      node('span', alert.message),
      node('span', formatTime(alert.timestamp), 'time')
    );
    root.append(item);
  }
};

const renderTimeline = (sessionId, events) => {
  const root = $('timeline');
  root.replaceChildren();
  $('timeline-title').textContent = 'Interaction timeline · ' + sessionId;
  $('timeline-empty').hidden = events.items.length > 0;
  for (const event of events.items) {
    const item = node('li', undefined, 'event');
    const button = node('button', undefined, 'event-button');
    button.type = 'button';
    const top = node('div', undefined, 'event-top');
    top.append(
      node('span', formatTime(event.timestamp), 'time'),
      node('span', event.kind, 'kind kind-' + event.kind)
    );
    const label = event.component || event.command || event.errorCode || event.sessionId || event.id;
    top.append(node('span', label, 'label'));
    if (event.durationMs !== undefined) top.append(node('span', formatDuration(event.durationMs), 'duration'));
    button.append(top);
    const detail = [];
    if (event.errorCode) detail.push(event.errorCode);
    if (event.message) detail.push(event.message);
    if (detail.length > 0) button.append(node('p', detail.join(' · '), 'event-detail'));
    button.addEventListener('click', () => {
      showPayload(event.id).catch((error) => setStatus(String(error), true));
    });
    item.append(button);
    root.append(item);
  }
};

const selectSession = async (sessionId) => {
  state.sessionId = sessionId;
  setStatus('Loading session ' + sessionId + '…', false);
  const data = await getJson(
    '/api/sessions/' + encodeURIComponent(sessionId) + '?limit=200&order=oldest'
  );
  renderTimeline(sessionId, data.events);
  setStatus('', false);
};

const showPayload = async (eventId) => {
  const event = await getJson('/api/events/' + encodeURIComponent(eventId));
  $('payload').textContent = JSON.stringify(event, null, 2);
  const dialog = $('payload-dialog');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
};

const refresh = async () => {
  const button = $('refresh');
  button.disabled = true;
  setStatus('Loading…', false);
  try {
    const since = Date.now() - state.windowMs;
    const overview = await getJson('/api/overview?since=' + since);
    renderKpis(overview);
    renderSessions(overview.sessions);
    renderErrors(overview.errors);
    renderAlerts(overview.alerts);
    if (state.sessionId) await selectSession(state.sessionId);
    setStatus('Updated ' + new Date().toLocaleTimeString(), false);
  } catch (error) {
    setStatus('Could not load inspector data: ' + String(error), true);
  } finally {
    button.disabled = false;
  }
};

$('refresh').addEventListener('click', () => {
  refresh();
});
$('window').addEventListener('change', (event) => {
  state.windowMs = Number(event.target.value);
  refresh();
});
$('payload-close').addEventListener('click', () => {
  $('payload-dialog').close();
});

refresh();
setInterval(refresh, 30000);
`;
