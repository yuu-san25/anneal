// Anneal workspace: sidebar, transcript, composer, run polling.

import { $, $$, api, esc, toast, timeOf, clock, markdown, applyTheme, toggleTheme, currentTheme, firstLine } from './lib.js';
import { renderDrawer, wireDrawer } from './settings.js';

const STAGES = [['map', 'Map'], ['build', 'Build'], ['audit', 'Audit'], ['verify', 'Verify']];
const state = {
  meta: null,
  config: null,
  runs: [],
  run: null,        // { summary, events }
  cwd: '',
  mode: 'local',
  poll: null,
};

const baseName = (path) => (path || '').replace(/\/+$/, '').split('/').pop() || path;

// ── Overlays ─────────────────────────────────────────────────────────────────
function openDrawer() {
  closeSide();
  $('#drawer').classList.add('open');
  $('#scrim').classList.add('open');
}
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#scrim').classList.remove('open');
}
function openSide() {
  $('#side').classList.add('open');
  $('#scrim').classList.add('open');
}
function closeSide() {
  $('#side').classList.remove('open');
  if (!$('#drawer').classList.contains('open')) $('#scrim').classList.remove('open');
}
function refreshDrawer() {
  renderDrawer(state.meta, state.config);
}

// ── Sidebar ──────────────────────────────────────────────────────────────────
function renderSidebar() {
  const groups = new Map();
  for (const run of state.runs) {
    const key = run.cwd || 'No folder';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  const projects = [...groups.entries()];
  $('#projects').innerHTML = projects.length
    ? projects.map(([cwd, runs]) => `
      <div class="project">
        <button class="project-btn" data-cwd="${esc(cwd)}" title="${esc(cwd)}">
          <svg><use href="#i-folder"/></svg>
          <span class="fname">${esc(baseName(cwd))}</span>
          <span class="count">${runs.length}</span>
        </button>
        <div class="runs">
          ${runs.slice(0, 8).map((run) => `
            <button class="run-link ${state.run?.summary.id === run.id ? 'active' : ''}" data-run="${esc(run.id)}" title="${esc(run.prompt)}">
              <span class="dot ${esc(run.status)}"></span>
              <span class="name">${esc(firstLine(run.prompt, 32))}</span>
            </button>`).join('')}
        </div>
      </div>`).join('')
    : `<p class="side-empty">No sessions yet.<br>Describe a task to begin.</p>`;

  const connected = state.meta.configured?.length ?? 0;
  $('#slotMeter').textContent = `${connected} / 5`;
  $('#slotBadge').textContent = `${connected}/5`;
  $('#slotBar').style.width = `${Math.max(3, (connected / 5) * 100)}%`;
  $('#slotDots').innerHTML = state.meta.slots
    .map((slot) => `<i class="${state.meta.configured?.includes(slot.id) ? 'on' : ''}" title="${esc(slot.id)}"></i>`)
    .join('');

  const hasProvider = state.meta.configured?.includes('architect-builder');
  const endpoint = state.config.slots?.['architect-builder']?.endpoint;
  $('#modelPillLabel').textContent = hasProvider ? endpoint?.model || 'Slot 1' : 'No provider';
  $('#modelPill').classList.toggle('on', Boolean(hasProvider));
  $('#footHint').textContent = hasProvider
    ? 'Runs map → build → audit → verify, then reports every check.'
    : 'Connect a provider to start your first run.';

  const chosen = state.cwd && state.runs.some((run) => run.cwd === state.cwd);
  $('#crumbProject').textContent = chosen ? baseName(state.cwd) : 'No project';
  $('#crumbProject').dataset.mode = state.mode;
  $('#crumbPath').textContent = chosen ? state.cwd : 'pick a folder in the composer';
  $('#projectPillLabel').textContent = state.cwd ? baseName(state.cwd) : 'Choose project';
  $('#modePillLabel').textContent = state.config.settings.allowCommands ? 'Commands on' : 'Commands off';
  $('#modePill').classList.toggle('on', state.config.settings.allowCommands);
  renderComposerState();
}

// ── Transcript ───────────────────────────────────────────────────────────────
function stageRail(events) {
  const started = events.filter((e) => e.type === 'stage' && e.status === 'started').map((e) => e.stage);
  const live = isLive();
  return `<div class="stage-rail">${STAGES.map(([id, label]) => {
    const seen = started.includes(id);
    const active = live && started[started.length - 1] === id;
    return `<span class="stage ${seen ? (active ? 'live' : 'done') : ''}"><span class="ring"></span>${label}</span>`;
  }).join('')}</div>`;
}

function rowFor(event) {
  if (event.type === 'assistant') {
    return `<div class="row assistant"><time>${timeOf(event.at)}</time><span class="tag">${esc(event.slot)}</span>
      <span class="txt">${esc(firstLine(event.text, 320))}</span></div>`;
  }
  if (event.type === 'tool') {
    return `<div class="row tool"><time>${timeOf(event.at)}</time><span class="tag">tool</span>
      <span class="txt"><b>${esc(event.name)}</b> ${esc(event.detail || '')}</span></div>`;
  }
  if (event.type === 'check') {
    return `<div class="row check ${event.passed ? 'pass' : 'fail'}"><time>${timeOf(event.at)}</time>
      <span class="tag">${event.passed ? 'pass' : 'fail'}</span>
      <span class="txt"><b>${esc(event.name)}</b>${event.passed ? '' : `\n${esc(firstLine(event.output, 400))}`}</span></div>`;
  }
  if (event.type === 'log') {
    return `<div class="row ${esc(event.level)}"><time>${timeOf(event.at)}</time><span class="tag">${esc(event.level)}</span>
      <span class="txt">${esc(event.message)}</span></div>`;
  }
  if (event.type === 'slot') {
    return `<div class="row"><time>${timeOf(event.at)}</time><span class="tag">slot</span>
      <span class="txt">${esc(event.note || event.action)}</span></div>`;
  }
  if (event.type === 'stage') {
    return `<div class="row"><time>${timeOf(event.at)}</time><span class="tag">stage</span>
      <span class="txt">${esc(event.stage)} ${esc(event.status)}${event.note ? ` — ${esc(event.note)}` : ''}</span></div>`;
  }
  return '';
}

function resultCard({ done, checks, failing, summary, changed, events }) {
  const live = isLive();
  if (live) {
    return `<div class="result-card live">
      <div class="result-top">
        <span class="result-ico"><svg><use href="#i-clock"/></svg></span>
        <div><b>Working through the ${esc(summary.stage)} stage</b><small>${events.length} events · ${checks.length} checks so far</small></div>
      </div>
    </div>`;
  }
  const failed = done?.status === 'failed';
  const title = failed
    ? 'Stopped before the checks were green'
    : checks.length && failing
      ? `${checks.length - failing} of ${checks.length} checks passing`
      : 'All checks passing';
  const bits = [];
  if (changed.length) bits.push(`${changed.length} file${changed.length === 1 ? '' : 's'} changed`);
  if (checks.length) bits.push(`${checks.length} check${checks.length === 1 ? '' : 's'}`);
  bits.push(`${events.length} events`);
  return `<div class="result-card ${failed ? 'fail' : 'pass'}">
    <div class="result-top">
      <span class="result-ico"><svg><use href="#${failed ? 'i-x' : 'i-check'}"/></svg></span>
      <div><b>${esc(title)}</b><small>${esc(bits.join(' · '))}</small></div>
    </div>
    ${changed.length ? `<div class="result-files">
      ${changed.map((file) => `<span class="file-chip"><svg><use href="#i-file"/></svg>${esc(file)}</span>`).join('')}
    </div>` : ''}
  </div>`;
}

function renderRun() {
  const thread = $('#thread');
  const run = state.run;
  if (!run) {
    thread.innerHTML = emptyState();
    bindStarters();
    renderChip(null);
    $('#stopBtn').hidden = true;
    renderComposerState();
    return;
  }
  const { summary, events } = run;
  const done = events.find((e) => e.type === 'done');
  const assistants = events.filter((e) => e.type === 'assistant');
  const lastText = done?.summary || assistants.at(-1)?.text || '';
  const ledgerRows = events.filter((e) => e.type !== 'done').map(rowFor).join('');
  const changed = done?.changedFiles ?? summary.changedFiles ?? [];
  const checks = events.filter((e) => e.type === 'check');
  const failing = checks.filter((e) => !e.passed).length;
  const live = isLive();

  thread.innerHTML = `
    <div class="turn">
      <div class="turn-head">
        <span class="avatar user">${esc((state.meta.user?.initials) || 'YOU')}</span>
        <span class="who">You</span>
        <span class="meta">${clock(summary.createdAt)}</span>
      </div>
      <div class="bubble-user">${esc(summary.prompt)}</div>
    </div>

    <div class="turn">
      <div class="turn-head">
        <svg class="avatar-mark" viewBox="0 0 28 28" aria-hidden="true"><use href="#mark"/></svg>
        <span class="who">Anneal</span>
        <span class="meta">${summary.cwd ? esc(baseName(summary.cwd)) : ''}</span>
      </div>
      ${stageRail(events)}
      ${lastText && !live ? `<div class="prose">${markdown(lastText)}</div>` : ''}
      ${resultCard({ done, checks, failing, summary, changed, events })}
      ${ledgerRows ? `
        <details class="ledger" ${live ? 'open' : ''}>
          <summary>
            <svg width="13" height="13" style="opacity:.55"><use href="#i-terminal"/></svg>
            Activity
            <span class="grow"></span>
            <span class="count">${events.length} events</span>
            <svg class="chev"><use href="#i-chev"/></svg>
          </summary>
          <div class="rows">${ledgerRows}</div>
        </details>` : ''}
    </div>`;

  const details = thread.querySelector('.ledger');
  if (details && live) details.open = true;
  scrollToEnd();
  renderChip(summary);
  $('#stopBtn').hidden = !live;
  renderComposerState();
}

function renderChip(summary) {
  const chip = $('#runChip');
  if (!summary) {
    chip.className = 'chip';
    chip.innerHTML = '<span class="dot"></span> Idle';
    return;
  }
  const status = summary.status;
  chip.className = `chip ${status === 'passed' ? 'ok' : status === 'failed' ? 'bad' : 'busy'}`;
  chip.innerHTML = `<span class="dot"></span> ${esc(status === 'running' ? 'Running' : status[0].toUpperCase() + status.slice(1))}`;
}

function emptyState() {
  const hasProvider = state.meta.configured?.includes('architect-builder');
  const chosen = state.cwd && state.runs.some((run) => run.cwd === state.cwd);
  const name = chosen ? baseName(state.cwd) : '';
  return `
    <div class="empty">
      <span class="eyebrow"><i class="pip"></i> Local-first · Bring your own key</span>
      <h1>Ship the change.<br><em>Keep the receipts.</em></h1>
      <p class="lead">Anneal maps ${name ? `<b>${esc(name)}</b>` : 'the codebase'}, builds in small batches, audits its own diff with fresh eyes, then runs your checks until they pass. <b>Five model slots, one loop.</b></p>

      <div class="pipeline">
        ${[
          ['01', 'Map', 'file-picker'],
          ['02', 'Build', 'architect'],
          ['03', 'Audit', 'gap-hunter'],
          ['04', 'Verify', 'fast-fixer'],
        ].map(([n, t, s]) => `<div class="step"><span class="n">${n}</span><span class="t">${t}</span><span class="s">${s}</span></div>`).join('')}
      </div>

      <div class="starters">
        ${[
          ['Add a health endpoint', 'API route + test', 'i-file', 'Add a health endpoint that returns the build version, and cover it with a test.'],
          ['Fix the failing build', 'trace it, patch it', 'i-terminal', 'Run the checks, find the root cause of the failing build, patch it, and rerun until green.'],
          ['Refactor a module', 'same API, green tests', 'i-layers', 'Refactor one module into smaller pieces while keeping the public API and the tests green.'],
          ['Explain this codebase', 'entry points + flow', 'i-spark', 'Map the entry points, data flow, and conventions of this codebase and explain them.'],
        ].map(([title, sub, icon, prompt]) => `
          <button class="starter" data-starter="${esc(prompt)}">
            <span class="ico"><svg><use href="#${icon}"/></svg></span>
            <span><b>${esc(title)}</b><span class="sub">${esc(sub)}</span></span>
          </button>`).join('')}
      </div>

      ${!hasProvider ? `
        <div class="connect-note">
          <span class="ico"><svg><use href="#i-key"/></svg></span>
          <p><b>Connect one provider to begin.</b> Any OpenAI-compatible endpoint works — slots 2–5 inherit slot 1.</p>
          <span class="grow"></span>
          <button class="btn sm" data-open-settings>Add provider</button>
        </div>` : ''}
    </div>`;
}

function bindStarters() {
  $$('[data-starter]').forEach((button) => {
    button.addEventListener('click', () => {
      $('#prompt').value = button.dataset.starter;
      autoGrow();
      $('#prompt').focus();
      renderComposerState();
    });
  });
  $$('[data-open-settings]').forEach((button) => button.addEventListener('click', openDrawer));
}

function scrollToEnd() {
  const box = $('#scroll');
  box.scrollTop = box.scrollHeight;
}

function isLive() {
  return state.run?.summary.status === 'running' || state.run?.summary.status === 'queued';
}

// ── Composer ─────────────────────────────────────────────────────────────────
function autoGrow() {
  const el = $('#prompt');
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
}

function renderComposerState() {
  const hasProvider = state.meta?.configured?.includes('architect-builder');
  $('#sendBtn').disabled = !hasProvider || !$('#prompt').value.trim() || isLive();
}

async function submitTask(event) {
  event?.preventDefault();
  const prompt = $('#prompt').value.trim();
  if (!prompt || isLive()) return;
  if (!state.meta.configured?.includes('architect-builder')) {
    toast('Connect slot 1 in Providers first.');
    openDrawer();
    return;
  }
  if (!state.cwd) {
    toast('Choose a project folder in the composer.');
    await loadWorkspace(undefined);
    return;
  }
  $('#prompt').value = '';
  autoGrow();
  try {
    const data = await api('/api/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, cwd: state.cwd, mode: state.mode }),
    });
    await loadRun(data.id);
    startPolling(data.id);
  } catch (error) {
    toast(error.message);
    $('#prompt').value = prompt;
    autoGrow();
  }
  renderComposerState();
}

function startPolling(id) {
  clearInterval(state.poll);
  state.poll = setInterval(() => pollRun(id), 1200);
}

async function pollRun(id) {
  try {
    const data = await api(`/api/runs/${id}`);
    state.run = { summary: data.summary, events: data.events };
    if (!isLive()) {
      clearInterval(state.poll);
      state.poll = null;
      await loadRuns();
      toast(data.summary.status === 'passed' ? 'Run finished: all checks passing.' : firstLine(data.summary.summary || 'Run finished.', 90));
    }
    renderRun();
    renderSidebar();
  } catch (error) {
    clearInterval(state.poll);
    state.poll = null;
    toast(error.message);
  }
}

async function loadRun(id) {
  const data = await api(`/api/runs/${id}`);
  state.run = { summary: data.summary, events: data.events };
  if (state.run.summary.cwd) state.cwd = state.run.summary.cwd;
  renderRun();
  renderSidebar();
  if (isLive()) startPolling(id);
}

async function loadRuns() {
  const data = await api('/api/runs');
  state.runs = data.runs;
  renderSidebar();
}

async function cancelRun() {
  if (!state.run) return;
  await api(`/api/runs/${state.run.summary.id}/cancel`, { method: 'POST' });
  toast('Cancelling…');
}

async function loadWorkspace(path) {
  const data = await api(`/api/workspace${path ? `?path=${encodeURIComponent(path)}` : ''}`);
  const cloud = data.cloudProjects || [];
  $('#dirList').innerHTML =
    `<div class="path">${esc(data.current)}</div>` +
    (data.parent ? `<button type="button" data-dir="${esc(data.parent)}">↑ Parent folder</button>` : '') +
    data.entries.map((entry) => `<button type="button" data-dir="${esc(entry.path)}">${esc(entry.name)}/</button>`).join('') +
    (cloud.length ? `<div class="dir-group">Cloud projects · ${esc(data.cloudRoot || '')}</div>` +
      cloud.map((project) => `
        <button type="button" class="cloud-row" data-dir="${esc(project.path)}" data-mode="cloud" title="${esc(project.remote || project.path)}">
          <span>${esc(project.name)}</span><span class="cloud-tag">cloud</span>
        </button>`).join('') : '') +
    `<div class="dir-add">
      <input id="repoInput" placeholder="owner/repo, or a new repo name" spellcheck="false" autocomplete="off" />
      <button type="button" data-repo-act="open">Open</button>
      <button type="button" data-repo-act="create">New</button>
    </div>`;
  $('#dirList').classList.add('open');
  renderSidebar();
}

/** Clone an existing repo, or create a private one, then select it. */
async function addCloudProject(kind) {
  const input = $('#repoInput');
  const value = input?.value.trim();
  if (!value) { toast('Type owner/repo, or a new repository name.'); return; }
  const buttons = $$('#dirList [data-repo-act]');
  buttons.forEach((button) => { button.disabled = true; });
  toast(kind === 'create' ? 'Creating the repository…' : 'Cloning…');
  try {
    const body = kind === 'create'
      ? { kind: 'cloud', create: true, name: value, private: true }
      : { kind: 'cloud', fullName: value };
    const data = await api('/api/projects', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    state.cwd = data.path;
    state.mode = 'cloud';
    toast(data.cloned ? `Cloned ${data.repo || value}.` : `Updated ${data.repo || value}.`);
    await loadWorkspace(data.path);
    $('#dirList').classList.remove('open');
    renderSidebar();
    renderRun();
  } catch (error) {
    toast(error.message);
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

// ── Downloads ────────────────────────────────────────────────────────────────
async function loadDownloads() {
  const menu = $('#dlMenu');
  try {
    const data = await api('/api/downloads');
    const row = (href, label, note) => href
      ? `<a href="${esc(href)}" download>${esc(label)}<small>${esc(note)}</small></a>`
      : `<span class="off">${esc(label)}<small>${esc(note)}</small></span>`;
    menu.innerHTML = [
      row(data.windows, 'Windows', '.exe installer'),
      row(data.macosArm, 'macOS', 'Apple silicon .dmg'),
      row(data.macosIntel, 'macOS', 'Intel .dmg'),
      row(data.linuxAppImage, 'Linux', '.AppImage'),
      row(data.linuxDeb, 'Linux', '.deb'),
      '<div class="sep"></div>',
      row(data.portable, 'Portable CLI', 'zip · runs with Bun'),
      `<p class="note">${esc(data.buildHint)}</p>`,
    ].join('');
  } catch {
    menu.innerHTML = '<span class="off">Downloads unavailable</span>';
  }
}

// ── Boot ─────────────────────────────────────────────────────────────────────
async function boot() {
  applyTheme(currentTheme());
  const [meta, config] = await Promise.all([api('/api/meta'), api('/api/config')]);
  state.meta = meta;
  state.config = config.config;
  state.meta.configured = config.configured;

  refreshDrawer();
  wireDrawer({
    getMeta: () => state.meta,
    getConfig: () => state.config,
    onSaved(next, configured) {
      state.config = next;
      state.meta.configured = configured;
      renderSidebar();
      renderRun();
    },
  });

  await loadRuns();
  renderSidebar();
  renderRun();
  loadDownloads();
  await loadWorkspace(undefined).catch(() => {});
  $('#dirList').classList.remove('open');

  // Opening the app lands on the last active session, otherwise a fresh start.
  const last = state.runs.find((r) => r.status === 'running' || r.status === 'queued');
  if (last) await loadRun(last.id);
  $('#saveStatus').textContent = `${state.meta.configured?.length ?? 0} of 5 slots connected`;
}

// ── Events ───────────────────────────────────────────────────────────────────
$('#composer').addEventListener('submit', submitTask);
$('#prompt').addEventListener('input', () => { autoGrow(); renderComposerState(); });
$('#prompt').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    submitTask();
  }
});
$('#stopBtn').addEventListener('click', cancelRun);

$('#newChat').addEventListener('click', () => {
  state.run = null;
  clearInterval(state.poll);
  state.poll = null;
  $('#prompt').value = '';
  autoGrow();
  renderRun();
  renderSidebar();
  $('#prompt').focus();
  closeSide();
});

$('#openSettings').addEventListener('click', openDrawer);
$('#modelPill').addEventListener('click', openDrawer);
$('#projectPill').addEventListener('click', async () => {
  if ($('#dirList').classList.contains('open')) return $('#dirList').classList.remove('open');
  await loadWorkspace(state.cwd || undefined);
});
$('#dirList').addEventListener('click', async (event) => {
  const repoAction = event.target.closest('[data-repo-act]');
  if (repoAction) { await addCloudProject(repoAction.dataset.repoAct); return; }
  const button = event.target.closest('[data-dir]');
  if (!button) return;
  state.cwd = button.dataset.dir;
  state.mode = button.dataset.mode || 'local';
  await loadWorkspace(button.dataset.dir);
  $('#dirList').classList.remove('open');
  renderSidebar();
  renderRun();
});
$('#modePill').addEventListener('click', () => {
  state.config.settings.allowCommands = !state.config.settings.allowCommands;
  renderSidebar();
});
$('#closeDrawer').addEventListener('click', closeDrawer);
$('#scrim').addEventListener('click', () => { closeDrawer(); closeSide(); });
$('#themeBtn').addEventListener('click', toggleTheme);
$('#sideTheme').addEventListener('click', toggleTheme);
$('#menuBtn').addEventListener('click', openSide);
$('#sideClose').addEventListener('click', closeSide);

$('#projects').addEventListener('click', (event) => {
  const run = event.target.closest('[data-run]');
  if (run) { loadRun(run.dataset.run); closeSide(); return; }
  const project = event.target.closest('[data-cwd]');
  if (project) {
    state.cwd = project.dataset.cwd;
    renderSidebar();
    toast(`Project set to ${baseName(state.cwd)}`);
  }
});

$('#dlBtn').addEventListener('click', async (event) => {
  event.stopPropagation();
  await loadDownloads();
  $('#dlMenu').classList.toggle('open');
});
$('#downloadLink').addEventListener('click', async (event) => {
  event.preventDefault();
  await loadDownloads();
  $('#dlMenu').classList.add('open');
  closeSide();
});
document.addEventListener('click', () => $('#dlMenu').classList.remove('open'));
$('#dlMenu').addEventListener('click', (event) => event.stopPropagation());

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeDrawer();
    closeSide();
    $('#dlMenu').classList.remove('open');
    $('#dirList').classList.remove('open');
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('#newChat').click();
  }
  if ((event.metaKey || event.ctrlKey) && event.key === ',') {
    event.preventDefault();
    openDrawer();
  }
});
window.addEventListener('resize', () => autoGrow());

boot().catch((error) => {
  console.error(error);
  toast(`Could not load the workspace: ${error.message}`);
});
