// Providers drawer: five slots, backup endpoints, the reference table, and
// run settings. Keys are write-only: the server returns a last-four hint.

import { $, $$, api, esc, toast } from './lib.js';

const EFFORTS = ['none', 'low', 'medium', 'high'];

function slotCard(slot, index, config) {
  const saved = config.slots?.[slot.id]?.endpoint;
  const backup = config.slots?.[slot.id]?.backup;
  const connected = Boolean(saved);
  const models = slot.models || [];
  return `
  <details class="slot-card ${connected ? 'connected' : ''}" data-slot="${slot.id}" ${index === 0 ? 'open' : ''}>
    <summary>
      <span class="slot-num">${index + 1}</span>
      <span class="slot-copy">
        <span class="slot-title">${esc(slot.title)}${slot.required ? '<span class="req">required</span>' : ''}</span>
        <span class="slot-sub">${esc(slot.required ? 'Runs every phase until you add more slots' : slot.behavior)}</span>
      </span>
      <span class="grow"></span>
      <span class="slot-state ${connected ? 'on' : ''}">${connected ? 'Connected' : slot.required ? 'Missing key' : 'Uses slot 1'}</span>
      <svg class="slot-chev"><use href="#i-chev"/></svg>
    </summary>
    <div class="slot-body">
      <p class="hint"><b>${esc(slot.modelHint)}</b><br>${esc(slot.providers.join(' · '))} · temp ${esc(slot.temperatureHint)}</p>
      <div class="grid2">
        <label class="lbl">Provider preset
          <select data-field="preset">
            <option value="">Choose…</option>
            ${(slot.providersList || []).map((p) => `<option value="${p.id}" data-url="${esc(p.baseUrl)}">${esc(p.label)}</option>`).join('')}
          </select>
        </label>
        <label class="lbl">Base URL
          <input data-field="baseUrl" spellcheck="false" placeholder="https://openrouter.ai/api/v1" value="${esc(saved?.baseUrl ?? '')}" />
        </label>
      </div>
      <div class="grid2">
        <label class="lbl">API key
          <input data-field="apiKey" type="password" autocomplete="off" spellcheck="false"
            placeholder="${saved?.hasApiKey ? `saved ${esc(saved.apiKeyHint)} · blank keeps it` : 'blank for local servers'}" />
        </label>
        <label class="lbl">Model ID
          <input data-field="model" list="m-${slot.id}" spellcheck="false" placeholder="${esc(models[0] ?? 'model-id')}" value="${esc(saved?.model ?? '')}" />
          <datalist id="m-${slot.id}">${models.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
        </label>
      </div>
      <div class="grid2">
        <label class="lbl">Temperature
          <input data-field="temperature" type="number" min="0" max="2" step="0.05" value="${saved?.temperature ?? ''}" placeholder="0.1" />
        </label>
        <label class="lbl">Reasoning effort
          <select data-field="reasoningEffort">
            ${EFFORTS.map((e) => `<option ${(saved?.reasoningEffort ?? 'none') === e ? 'selected' : ''}>${e}</option>`).join('')}
          </select>
        </label>
      </div>
      <label class="check">
        <input type="checkbox" data-field="omitTemp" ${saved && saved.temperature === null ? 'checked' : ''} />
        Omit temperature entirely (Savant-style models)
      </label>
      <details>
        <summary class="mini-link" style="cursor:pointer">Backup failover endpoint</summary>
        <div class="grid2" style="margin-top:8px">
          <label class="lbl">Backup base URL
            <input data-field="backup.baseUrl" spellcheck="false" placeholder="https://api.groq.com/openai/v1" value="${esc(backup?.baseUrl ?? '')}" />
          </label>
          <label class="lbl">Backup model
            <input data-field="backup.model" spellcheck="false" value="${esc(backup?.model ?? '')}" />
          </label>
        </div>
        <div class="grid2">
          <label class="lbl">Backup key
            <input data-field="backup.apiKey" type="password" autocomplete="off" placeholder="${backup ? 'blank keeps it' : 'optional'}" />
          </label>
        </div>
        <p class="hint" style="border-color:var(--line-strong)">Used automatically on HTTP 429 or 5xx, so a rate limit never ends the run.</p>
      </details>
      <div style="display:flex;align-items:center;gap:9px;margin-top:14px;padding-top:12px;border-top:1px dashed var(--line)">
        <button type="button" class="btn sm" data-act="test">Test</button>
        <span style="font-size:11.5px;color:var(--ink-3)">One 8-token request, with failover.</span>
      </div>
      <div class="result" data-result></div>
    </div>
  </details>`;
}

export function renderDrawer(meta, config) {
  const slots = meta.slots.map((slot, i) =>
    slotCard({ ...slot, providersList: meta.providers, models: meta.models[slot.id] }, i, config),
  ).join('');

  const s = config.settings || meta.defaults;
  $('#drawerBody').innerHTML = `
    <div id="slotList">${slots}</div>

    <div class="settings-group">GitHub</div>
    <div class="panel-card ${config.github?.connected ? 'connected' : ''}" style="padding:13px 14px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:9px">
        <span class="slot-state ${config.github?.connected ? 'on' : ''}">${config.github?.connected ? `Connected ${esc(config.github.tokenHint)}` : 'Not connected'}</span>
        <span class="grow" style="flex:1"></span>
        <button class="btn sm" type="button" data-act="verify-github">Verify</button>
      </div>
      <label class="lbl">Personal access token <span class="opt">· repo scope, stored server-side</span>
        <input data-secret="githubToken" type="password" autocomplete="off" spellcheck="false"
          placeholder="${config.github?.connected ? 'saved · blank keeps it' : 'ghp_…'}" />
      </label>
      <p class="hint" style="margin:9px 0 0">Used to list and create repositories, clone cloud projects, and push a finished run. The token is never returned to this page.</p>
      <div class="result" data-result="github"></div>
    </div>

    <div class="settings-group">Web access</div>
    <div class="panel-card ${config.web?.enabled ? 'connected' : ''}" style="padding:13px 14px">
      <label class="check" style="margin:0 0 10px">
        <input type="checkbox" data-web="enabled" ${config.web?.enabled ? 'checked' : ''} />
        Let the agent read and search the public web
      </label>
      <div class="grid2">
        <label class="lbl">Base URL
          <input data-web="baseUrl" spellcheck="false" placeholder="${esc(meta.webDefault ?? '')}" value="${esc(config.web?.baseUrl ?? '')}" />
        </label>
        <label class="lbl">API key
          <input data-web="apiKey" type="password" autocomplete="off" spellcheck="false"
            placeholder="${config.web?.hasApiKey ? `saved ${esc(config.web.apiKeyHint)} · blank keeps it` : 'optional'}" />
        </label>
      </div>
      <div style="display:flex;align-items:center;gap:8px;margin-top:9px">
        <button class="btn sm" type="button" data-act="test-web">Test web access</button>
        <span class="slot-state">Adds web_fetch and web_search tools</span>
      </div>
      <p class="hint" style="margin:9px 0 0">Compatible with the Obscura worker (/fetch, /search, /detail). The agent uses it for docs and API shapes instead of guessing.</p>
      <div class="result" data-result="web"></div>
    </div>

    <div class="settings-group">Run behaviour</div>
    <div class="grid2">
      <label class="lbl">Repair attempts per check
        <input data-setting="maxRetries" type="number" min="0" max="10" value="${s.maxRetries}" />
      </label>
      <label class="lbl">Time budget (minutes)
        <input data-setting="timeBudgetMinutes" type="number" min="5" max="240" value="${s.timeBudgetMinutes}" />
      </label>
      <label class="lbl">Max payload (MB)
        <input data-setting="maxPayloadMb" type="number" min="0.5" max="100" step="0.1" value="${s.maxPayloadMb}" />
      </label>
      <label class="lbl">Model turns per stage
        <input data-setting="maxSteps" type="number" min="5" max="400" value="${s.maxSteps}" />
      </label>
    </div>
    <label class="lbl" style="margin-top:2px">Verify commands <span class="opt">· one per line, empty auto-detects</span>
      <textarea data-setting="verifyCommands" rows="2" style="width:100%;margin-top:4px;padding:7px 9px;border-radius:7px;
        border:1px solid var(--line-strong);background:var(--panel-2);font:12px var(--mono);outline:none;resize:vertical">${esc((s.verifyCommands || []).join('\n'))}</textarea>
    </label>
    <label class="check" style="margin-top:10px"><input type="checkbox" data-setting="allowCommands" ${s.allowCommands ? 'checked' : ''} /> Let the agent run shell commands</label>
    <label class="check"><input type="checkbox" data-setting="freshContextAuditWithoutSlot4" ${s.freshContextAuditWithoutSlot4 ? 'checked' : ''} /> Run the fresh-context audit on slot 1 when slot 4 is empty</label>

    <div class="settings-group">Recommended models per slot</div>
    <div class="ref">
      <table>
        <thead><tr><th>Slot</th><th>Size / speed</th><th>Temp</th><th>Providers</th></tr></thead>
        <tbody>
          ${meta.slots.map((slot) => `
            <tr>
              <td>${esc(slot.title)}</td>
              <td>${esc(slot.modelHint)}</td>
              <td><code>${esc(slot.temperatureHint)}</code></td>
              <td>${esc(slot.providers.join(', '))}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <p style="font-size:11px;color:var(--ink-3);margin:10px 0 0;line-height:1.6">
      Keys stay server-side in <code style="font-family:var(--mono)">.harness/config.json</code> and are never sent back to this page.
      Anneal sends no telemetry. Each slot falls back to slot 1, so one key is a complete setup.
    </p>`;
}

export function collectDrawer(meta, config) {
  const slots = {};
  for (const card of $$('.slot-card[data-slot]')) {
    const id = card.dataset.slot;
    const field = (name) => card.querySelector(`[data-field="${name}"]`);
    const baseUrl = field('baseUrl').value.trim();
    const model = field('model').value.trim();
    if (!baseUrl || !model) continue;
    const omit = field('omitTemp').checked;
    const temp = field('temperature').value;
    const endpoint = {
      baseUrl,
      model,
      apiKey: field('apiKey').value,
      temperature: omit || temp === '' ? null : Number(temp),
      reasoningEffort: field('reasoningEffort').value,
    };
    const backupUrl = field('backup.baseUrl').value.trim();
    const backupModel = field('backup.model').value.trim();
    slots[id] = {
      endpoint,
      backup: backupUrl && backupModel
        ? { ...endpoint, baseUrl: backupUrl, model: backupModel, apiKey: field('backup.apiKey').value }
        : null,
    };
  }
  const num = (name, fallback) => {
    const el = document.querySelector(`[data-setting="${name}"]`);
    return el ? Number(el.value) : fallback;
  };
  const settings = {
    ...config.settings,
    maxRetries: num('maxRetries', config.settings.maxRetries),
    timeBudgetMinutes: num('timeBudgetMinutes', config.settings.timeBudgetMinutes),
    maxPayloadMb: num('maxPayloadMb', config.settings.maxPayloadMb),
    maxSteps: num('maxSteps', config.settings.maxSteps),
    verifyCommands: $('#drawerBody [data-setting="verifyCommands"]').value
      .split('\n').map((line) => line.trim()).filter(Boolean),
    allowCommands: $('#drawerBody [data-setting="allowCommands"]').checked,
    freshContextAuditWithoutSlot4: $('#drawerBody [data-setting="freshContextAuditWithoutSlot4"]').checked,
  };
  const web = {
    enabled: $('#drawerBody [data-web="enabled"]').checked,
    baseUrl: $('#drawerBody [data-web="baseUrl"]').value.trim(),
    apiKey: $('#drawerBody [data-web="apiKey"]').value,
  };
  const github = { token: $('#drawerBody [data-secret="githubToken"]').value.trim() };
  return { version: 1, slots, settings, web, github };
}

export function wireDrawer({ getMeta, getConfig, onSaved }) {
  const body = $('#drawerBody');
  body.addEventListener('change', (event) => {
    const preset = event.target.closest('[data-field="preset"]');
    if (!preset) return;
    const url = preset.selectedOptions[0]?.dataset.url;
    if (url) preset.closest('.slot-card').querySelector('[data-field="baseUrl"]').value = url;
  });

  body.addEventListener('click', async (event) => {
    const verify = event.target.closest('[data-act="verify-github"]');
    if (verify) {
      const out = body.querySelector('[data-result="github"]');
      out.className = 'result show';
      out.textContent = 'Checking the token…';
      try {
        await save({ quiet: true });
        const data = await api('/api/github/user');
        out.classList.add(data.connected ? 'ok' : 'bad');
        out.textContent = data.connected
          ? `Connected as ${data.login}${data.name ? ` (${data.name})` : ''}.`
          : `Not connected: ${data.error ?? 'no token saved'}`;
      } catch (error) {
        out.classList.add('bad');
        out.textContent = error.message;
      }
      return;
    }
    const testWeb = event.target.closest('[data-act="test-web"]');
    if (testWeb) {
      const out = body.querySelector('[data-result="web"]');
      out.className = 'result show';
      out.textContent = 'Calling /me…';
      testWeb.disabled = true;
      try {
        await save({ quiet: true });
        const data = await api('/api/web/test', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        out.classList.add(data.ok ? 'ok' : 'bad');
        out.textContent = `${data.ok ? 'Web access works' : 'Failed'} · HTTP ${data.status} · ${data.ms} ms\n${String(data.sample ?? '').slice(0, 240)}`;
      } catch (error) {
        out.classList.add('bad');
        out.textContent = error.message;
      } finally {
        testWeb.disabled = false;
      }
      return;
    }
    const button = event.target.closest('[data-act="test"]');
    if (!button) return;
    const card = button.closest('.slot-card');
    const result = card.querySelector('[data-result]');
    result.className = 'result show';
    result.textContent = 'Sending a probe…';
    button.disabled = true;
    try {
      await save({ quiet: true });
      const data = await api('/api/test-slot', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slot: card.dataset.slot }),
      });
      result.classList.add(data.ok ? 'ok' : 'bad');
      result.textContent = `${data.ok ? 'Connected' : 'Failed'} · HTTP ${data.status} · ${data.ms} ms` +
        (data.failover ? ' · answered on backup' : '') + `\n${String(data.sample ?? '').slice(0, 300)}`;
    } catch (error) {
      result.classList.add('bad');
      result.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  async function save({ quiet = false } = {}) {
    const meta = getMeta();
    const payload = collectDrawer(meta, getConfig());
    const hasOther = payload.github.token || payload.web.enabled || payload.web.apiKey;
    if (!payload.slots['architect-builder'] && !hasOther) {
      if (!quiet) toast('Slot 1 needs a base URL and a model.');
      throw new Error('Slot 1 needs a base URL and a model.');
    }
    const data = await api('/api/config', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    onSaved(data.config, data.configured);
    if (!quiet) toast('Saved. New runs use these slots.');
    return data;
  }

  $('#saveBtn').addEventListener('click', () => save().catch((error) => toast(error.message)));
  $('#testAllBtn').addEventListener('click', () => {
    const first = $('.slot-card');
    if (!first) return;
    first.open = true;
    first.querySelector('[data-act="test"]')?.click();
  });
  return { save };
}
