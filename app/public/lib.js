// Shared helpers, theme, and a small safe markdown renderer.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const api = async (path, init) => {
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.errors?.[0] || `Request failed (${res.status})`);
  return data;
};

let toastTimer;
export function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

export const timeOf = (at) => new Date(at).toLocaleTimeString([], { hour12: false });
export const clock = (at) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ── Theme ────────────────────────────────────────────────────────────────────
export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('anneal-theme', theme); } catch {}
  const next = theme === 'dark' ? 'light' : 'dark';
  $('#themeIcon use')?.setAttribute('href', theme === 'light' ? '#i-sun' : '#i-moon');
  $('#sideTheme use')?.setAttribute('href', next === 'light' ? '#i-sun' : '#i-moon');
  const label = $('#themeLabel');
  if (label) label.textContent = `Appearance · ${theme === 'dark' ? 'Dark' : 'Light'}`;
  const root = document.querySelector('#themeBtn');
  if (root) root.setAttribute('aria-pressed', String(theme === 'dark'));
  const btn = $('#sideTheme');
  if (btn) {
    btn.setAttribute('aria-label', `Switch to ${next} theme`);
    btn.title = `Switch to ${next} theme`;
  }
}

export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  return next;
}

// ── Markdown ─────────────────────────────────────────────────────────────────
// Deliberately small: paragraphs, lists, fenced blocks, inline code, emphasis
// and links. Everything is escaped first, so model output cannot inject HTML.
export function markdown(text) {
  const source = String(text ?? '');
  const blocks = [];
  let body = source.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
    blocks.push(`<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });

  const inline = (line) =>
    esc(line)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');

  const lines = body.split('\n');
  const out = [];
  let list = null;
  let para = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    list = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const bullet = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if (/^\u0000\d+\u0000$/.test(line.trim())) { flushPara(); flushList(); out.push(line.trim()); continue; }
    if (heading) {
      flushPara(); flushList();
      out.push(`<p><strong>${inline(heading[2])}</strong></p>`);
      continue;
    }
    if (bullet) {
      flushPara();
      const tag = /^\d/.test(bullet[1]) ? 'ol' : 'ul';
      if (list && list.tag !== tag) flushList();
      list ??= { tag, items: [] };
      list.items.push(bullet[2]);
      continue;
    }
    if (list) flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return out.join('\n').replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[Number(i)]);
}

export function firstLine(text, max = 48) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
