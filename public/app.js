// Subscription Minder — single-page PWA, no build step.

// ---------- tiny helpers ----------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = s => new Raw(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Tagged template that escapes interpolations (arrays are joined, raw() passes through). */
function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => {
    const part = Array.isArray(v) ? v.map(x => (x instanceof Raw ? x.s : esc(x))).join('')
      : v instanceof Raw ? v.s : (v === false || v == null ? '' : esc(v));
    out += part + strings[i + 1];
  });
  return raw(out);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-requested-with': 'subscription-minder' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : {};
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

const pad = n => String(n).padStart(2, '0');
function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
function fmtDate(dateStr, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
}
function relDays(n) {
  if (n < -1) return `${-n} days ago`;
  if (n === -1) return 'yesterday';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n < 60) return `in ${n} days`;
  const months = Math.round(n / 30.44);
  if (months < 24) return `in ${months} months`;
  return `in ${(n / 365.25).toFixed(1)} years`;
}
function money(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: amount >= 1000 ? 0 : 2 }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}
function urgency(item) {
  if (item.days_left < 0) return 'overdue';
  if (item.days_left <= 7) return 'urgent';
  if (item.days_left <= 30) return 'soon';
  return 'ok';
}
function verb(item, past = false) {
  if (item.kind === 'expiry') return past ? 'Expired' : 'Expires';
  if (!item.auto_renew) return past ? 'Was due' : 'Due';
  return past ? 'Renewed' : 'Renews';
}
const CYCLE_LABEL = { day: 'day', week: 'week', month: 'month', year: 'year' };
function cycleText(item) {
  if (!item.cycle_unit) return '';
  const n = item.cycle_count || 1;
  return n === 1 ? `/${CYCLE_LABEL[item.cycle_unit]}` : ` every ${n} ${CYCLE_LABEL[item.cycle_unit]}s`;
}

// ---------- logos ----------

function hue(s) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
function fallbackLogo(item, cls = '') {
  const cat = state.config.categories[item.category];
  if (!item.domain && cat && ['passport', 'id_card', 'warranty', 'vehicle', 'credit_card'].includes(item.category)) {
    return html`<div class="logo emoji ${cls}">${cat.icon}</div>`;
  }
  const initials = (item.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return html`<div class="logo ${cls}" style="background:hsl(${hue(item.name || '')} 55% 48%)">${initials}</div>`;
}
function logo(item, cls = '') {
  const src = item.logo_url || (item.domain ? `/api/logo/${encodeURIComponent(item.domain)}` : null);
  if (!src) return fallbackLogo(item, cls);
  // If the image fails, the global error handler swaps in the fallback stored in data-fallback.
  return html`<div class="logo ${cls}" data-fallback="${fallbackLogo(item, cls).s}"><img src="${src}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>`;
}
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG') return;
  const box = img.closest('.logo[data-fallback]');
  if (box) box.outerHTML = box.dataset.fallback;
}, true);

// ---------- state & routing ----------

const state = { config: null, user: null, items: [], today: todayLocal(), filter: 'all', search: '', showArchived: false };

function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  if (!state.user) return renderAuth(state.config.signupAllowed && hash === 'signup' ? 'signup' : 'login');
  if (hash === 'new') return renderItemForm(null);
  if (hash.startsWith('item/')) return renderItemForm(Number(hash.split('/')[1]));
  if (hash === 'settings') return renderSettings();
  return renderDashboard();
}
window.addEventListener('hashchange', route);

function shell(content, active) {
  $('#app').innerHTML = html`
    <header class="topbar"><div class="topbar-inner">
      <a class="brand" href="#/"><img src="/icons/icon.svg" alt=""><span class="brand-text">Subscription Minder</span></a>
      <nav class="nav">
        <a href="#/" class="${active === 'home' ? 'active' : ''}">Dashboard</a>
        <a href="#/settings" class="${active === 'settings' ? 'active' : ''}">Settings</a>
      </nav>
    </div></header>
    <main>${content}</main>`.s;
  window.scrollTo(0, 0);
}

// ---------- auth ----------

function renderAuth(mode) {
  const signup = mode === 'signup';
  $('#app').innerHTML = html`
    <div class="auth">
      <div class="brand"><img src="/icons/icon.svg" alt="">Subscription Minder</div>
      <div class="card">
        <h3>${signup ? 'Create your account' : 'Sign in'}</h3>
        <div id="err"></div>
        <form id="auth-form">
          ${signup ? html`<label class="field">Name <input type="text" name="name" autocomplete="name"></label>` : ''}
          <label class="field">Email <input type="email" name="email" required autocomplete="email"></label>
          <label class="field">Password <input type="password" name="password" required minlength="${signup ? 8 : 1}"
            autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
          <button class="btn primary" type="submit">${signup ? 'Create account' : 'Sign in'}</button>
        </form>
      </div>
      ${state.config.signupAllowed ? html`<p class="sub" style="text-align:center">
        ${signup ? raw('Already have an account? <a href="#/login">Sign in</a>') : raw('New here? <a href="#/signup">Create an account</a>')}
      </p>` : ''}
    </div>`.s;
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = Object.fromEntries(f);
    body.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      const { user } = await api(`/api/auth/${signup ? 'signup' : 'login'}`, { method: 'POST', body });
      state.user = user;
      location.hash = '#/';
      await loadItems();
      route();
      if (signup) toast('Welcome! Add your first subscription or document.');
    } catch (err) {
      $('#err').innerHTML = html`<div class="error">${err.message}</div>`.s;
    }
  });
}

// ---------- dashboard ----------

async function loadItems() {
  const data = await api('/api/items');
  state.items = data.items;
  state.today = data.today;
}

const FILTERS = [
  ['all', 'All'],
  ['renewal', 'Renewals'],
  ['expiry', 'Expiring'],
];

function itemRow(item) {
  const u = item.archived ? 'ok' : urgency(item);
  const cat = state.config.categories[item.category];
  const meta = [cat?.label, item.reference].filter(Boolean).join(' · ');
  const showCost = item.cost != null;
  return html`
    <a class="item u-${u} ${item.archived ? 'archived' : ''}" href="#/item/${item.id}">
      ${logo(item)}
      <div class="main">
        <div class="name">${item.name}</div>
        <div class="meta">${meta}</div>
      </div>
      <div class="right">
        ${showCost ? html`<div class="cost">${money(item.cost, item.currency)}<span class="hint">${cycleText(item)}</span></div>` : ''}
        <div class="date"><span class="pill ${u}">${relDays(item.days_left)}</span></div>
        <div class="date">${verb(item, item.days_left < 0)} ${fmtDate(item.due_date, { day: 'numeric', month: 'short', year: item.days_left > 300 || item.days_left < -300 ? 'numeric' : undefined })}</div>
      </div>
    </a>`;
}

function renderDashboard() {
  const active = state.items.filter(i => !i.archived);

  // Monthly / yearly totals, per currency.
  const monthly = {};
  for (const i of active) if (i.monthly_cost != null) monthly[i.currency] = (monthly[i.currency] || 0) + i.monthly_cost;
  const currencies = Object.keys(monthly).sort((a, b) => monthly[b] - monthly[a]);
  const fmtTotals = mult => currencies.length
    ? currencies.map(c => money(monthly[c] * mult, c)).join(' + ')
    : '—';
  const next30 = active.filter(i => i.days_left >= 0 && i.days_left <= 30).length;
  const attention = active.filter(i => i.days_left < 0).length;
  const docs = active.filter(i => i.kind === 'expiry').length;

  const q = state.search.trim().toLowerCase();
  const visible = state.items.filter(i => {
    if (i.archived && !state.showArchived) return false;
    if (state.filter === 'renewal' || state.filter === 'expiry') { if (i.kind !== state.filter) return false; }
    else if (state.filter !== 'all' && i.category !== state.filter) return false;
    if (q && !`${i.name} ${i.reference || ''} ${i.notes || ''} ${i.domain || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const groups = [
    ['Needs attention', visible.filter(i => !i.archived && i.days_left < 0)],
    ['Next 30 days', visible.filter(i => !i.archived && i.days_left >= 0 && i.days_left <= 30)],
    ['Next 6 months', visible.filter(i => !i.archived && i.days_left > 30 && i.days_left <= 183)],
    ['Later', visible.filter(i => !i.archived && i.days_left > 183)],
    ['Archived', visible.filter(i => i.archived)],
  ].filter(([, list]) => list.length);

  const usedCats = [...new Set(state.items.map(i => i.category))];
  const chips = [...FILTERS, ...usedCats.map(c => [c, state.config.categories[c]?.label || c])];

  const greeting = state.user.name ? `Hi ${state.user.name.split(' ')[0]}` : 'Your renewals';

  shell(html`
    <h1>${greeting}</h1>
    <p class="sub">${state.items.length ? `Tracking ${active.length} item${active.length === 1 ? '' : 's'}.` : 'Nothing tracked yet.'}</p>

    ${state.items.length ? html`
      <section class="stats">
        <div class="stat"><div class="label">Monthly spend</div><div class="value">${fmtTotals(1)}</div></div>
        <div class="stat"><div class="label">Per year</div><div class="value">${fmtTotals(12)}</div></div>
        <div class="stat"><div class="label">Due in 30 days</div><div class="value">${next30}</div></div>
        <div class="stat ${attention ? 'alert' : ''}"><div class="label">${attention ? 'Expired / overdue' : 'Documents tracked'}</div>
          <div class="value">${attention || docs}</div></div>
      </section>
      <div class="toolbar">
        <div class="chips">${chips.map(([k, l]) => html`<button class="chip ${state.filter === k ? 'on' : ''}" data-filter="${k}">${l}</button>`)}</div>
        <input class="search" type="search" placeholder="Search" value="${state.search}" aria-label="Search">
      </div>
      ${groups.length ? groups.map(([title, list]) => html`<h2>${title}</h2><div class="list">${list.map(itemRow)}</div>`)
        : html`<div class="empty" style="margin-top:20px">Nothing matches.</div>`}
      ${state.items.some(i => i.archived) ? html`<p><label class="check"><input type="checkbox" id="show-arch" ${state.showArchived ? 'checked' : ''}> Show archived</label></p>` : ''}
    ` : html`
      <div class="empty">
        <div class="big">🗓️</div>
        <p><b>Add the things that renew or expire.</b><br>Streaming services, insurance, domains, passports, driving licences, credit cards…</p>
        <a class="btn primary" href="#/new">Add your first item</a>
      </div>`}
    <a class="btn primary fab" href="#/new" aria-label="Add item" title="Add item">+</a>
  `, 'home');

  $$('[data-filter]').forEach(b => b.addEventListener('click', () => { state.filter = b.dataset.filter; renderDashboard(); }));
  const search = $('.search');
  search?.addEventListener('input', (e) => {
    state.search = e.target.value;
    const pos = e.target.selectionStart;
    renderDashboard();
    const s = $('.search');
    s.focus();
    s.setSelectionRange(pos, pos);
  });
  $('#show-arch')?.addEventListener('change', e => { state.showArchived = e.target.checked; renderDashboard(); });
}

// ---------- item form ----------

function ruleSummary(rule, dueDate) {
  const lead = Number(rule.lead_days) || 0;
  const rep = Number(rule.repeat_days) || 0;
  const start = dueDate ? ` (${fmtDate(addDays(dueDate, -lead), { day: 'numeric', month: 'short', year: 'numeric' })})` : '';
  const channels = [rule.push && 'push', rule.email && 'email'].filter(Boolean).join(' + ') || 'no channel selected';
  const when = lead === 0 ? `On the day${start}` : `${lead} day${lead === 1 ? '' : 's'} before${start}`;
  const then = rep > 0 && lead > 0 ? `, then every ${rep} day${rep === 1 ? '' : 's'} until the date` : rep > 0 ? '' : ', once';
  return `${when}${then} — via ${channels}.`;
}

const PRESETS = [
  ['On the day', { lead_days: 0, repeat_days: 0 }],
  ['1 day before', { lead_days: 1, repeat_days: 0 }],
  ['1 week before', { lead_days: 7, repeat_days: 0 }],
  ['1 month, weekly', { lead_days: 30, repeat_days: 7 }],
  ['3 months, monthly', { lead_days: 90, repeat_days: 30 }],
  ['9 months, monthly', { lead_days: 270, repeat_days: 30 }],
];

async function renderItemForm(id) {
  const cats = state.config.categories;
  let item;
  if (id) {
    try {
      item = (await api(`/api/items/${id}`)).item;
    } catch {
      toast('Item not found');
      location.hash = '#/';
      return;
    }
  } else {
    item = {
      name: '', category: 'subscription', kind: 'renewal', domain: '', logo_url: '', cost: '', currency: guessCurrency(),
      cycle_unit: 'month', cycle_count: 1, due_date: '', auto_renew: true, reference: '', notes: '', archived: false,
      reminders: cats.subscription.rules.map(r => ({ ...r, push: true, email: true })),
    };
  }
  // Working copy of the form state.
  const f = structuredClone(item);
  let rulesTouched = !!id;
  let categoryTouched = !!id;

  const draw = () => {
    const isExpiry = f.kind === 'expiry';
    shell(html`
      <p><a href="#/">← Back</a></p>
      <div class="logo-row" style="margin-bottom:16px">
        <div id="logo-preview">${logo(f, 'lg')}</div>
        <div><h1>${id ? f.name || 'Edit item' : 'New item'}</h1>
          ${id ? html`<div class="sub" style="margin:0">${verb(item, item.days_left < 0)} ${relDays(item.days_left)} · ${fmtDate(item.due_date)}
            ${item.next_reminder ? html`<br>Next reminder ${relDays(daysBetween(state.today, item.next_reminder))}` : ''}</div>` : ''}
        </div>
      </div>
      <div id="err"></div>
      <form id="item-form" novalidate>
        <div class="card"><div class="grid">
          <label class="field full">Name
            <input type="text" name="name" value="${f.name}" list="services" required placeholder="e.g. Netflix, Passport, Visa card" autocomplete="off">
            <datalist id="services">${state.config.services.map(s => html`<option value="${s.name}">`)}</datalist>
          </label>
          <label class="field">Category
            <select name="category">${Object.entries(cats).map(([k, c]) => html`<option value="${k}" ${f.category === k ? 'selected' : ''}>${c.icon} ${c.label}</option>`)}</select>
          </label>
          <div class="field" style="display:grid;gap:5px;font-size:13px;font-weight:600;color:var(--muted)">Type
            <div class="seg" role="group">
              <button type="button" data-kind="renewal" class="${!isExpiry ? 'on' : ''}">Renews</button>
              <button type="button" data-kind="expiry" class="${isExpiry ? 'on' : ''}">Expires</button>
            </div>
          </div>
          <label class="field">${isExpiry ? 'Expiry date' : 'Next renewal / payment date'}
            <input type="date" name="due_date" value="${f.due_date}" required>
          </label>
          ${isExpiry ? html`
            <label class="field">Reference <span class="hint">e.g. last 4 digits, document no.</span>
              <input type="text" name="reference" value="${f.reference || ''}" maxlength="120">
            </label>` : html`
            <label class="field">Repeats
              <div class="row">
                <input type="number" name="cycle_count" min="1" max="120" value="${f.cycle_count || 1}" style="max-width:80px" ${f.cycle_unit ? '' : 'disabled'}>
                <select name="cycle_unit">
                  ${[['', 'Does not repeat'], ['day', 'Day(s)'], ['week', 'Week(s)'], ['month', 'Month(s)'], ['year', 'Year(s)']]
                    .map(([v, l]) => html`<option value="${v}" ${(f.cycle_unit || '') === v ? 'selected' : ''}>${l}</option>`)}
                </select>
              </div>
            </label>`}
          ${isExpiry ? '' : html`
            <label class="field">Cost
              <div class="row">
                <input type="number" name="cost" min="0" step="0.01" inputmode="decimal" value="${f.cost ?? ''}" placeholder="0.00">
                <input type="text" name="currency" value="${f.currency}" maxlength="3" style="max-width:80px;text-transform:uppercase" aria-label="Currency">
              </div>
            </label>
            <label class="check" style="align-self:end;min-height:42px"><input type="checkbox" name="auto_renew" ${f.auto_renew ? 'checked' : ''}>
              Renews automatically <span class="hint">(date moves on by itself)</span></label>
            <label class="field">Reference <span class="hint">optional — account, plan…</span>
              <input type="text" name="reference" value="${f.reference || ''}" maxlength="120">
            </label>`}
          <label class="field ${isExpiry ? '' : ''}">Website <span class="hint">used to fetch the logo</span>
            <input type="text" name="domain" value="${f.domain || ''}" placeholder="netflix.com" inputmode="url" autocapitalize="off" autocorrect="off">
          </label>
          <details class="full"><summary class="hint" style="cursor:pointer">Use a custom logo image</summary>
            <label class="field" style="margin-top:8px">Logo image URL
              <input type="url" name="logo_url" value="${f.logo_url || ''}" placeholder="https://…/logo.png">
            </label>
          </details>
          <label class="field full">Notes
            <textarea name="notes" maxlength="4000" placeholder="How to cancel, login hints, renewal requirements…">${f.notes || ''}</textarea>
          </label>
        </div></div>

        <div class="card">
          <h3>Reminders</h3>
          <p class="hint" style="margin-top:-6px">Choose how far ahead to start warning you, and how often to repeat until the date.</p>
          <div id="rules">${f.reminders.map((r, i) => html`
            <div class="rule" data-i="${i}">
              <label class="field">Start warning <span class="hint">days before</span>
                <input type="number" min="0" max="3650" data-k="lead_days" value="${r.lead_days}"></label>
              <label class="field">Repeat every <span class="hint">days (0 = once)</span>
                <input type="number" min="0" max="365" data-k="repeat_days" value="${r.repeat_days}"></label>
              <label class="check"><input type="checkbox" data-k="push" ${r.push ? 'checked' : ''}> Push</label>
              <label class="check"><input type="checkbox" data-k="email" ${r.email ? 'checked' : ''}> Email</label>
              <button type="button" class="btn ghost x" data-remove="${i}" aria-label="Remove reminder">✕</button>
              <div class="rule-summary">${ruleSummary(r, f.due_date)}</div>
            </div>`)}
          </div>
          ${f.reminders.length ? '' : html`<p class="hint">No reminders — you won't be notified about this item.</p>`}
          <div class="presets">
            <span class="hint" style="align-self:center">Add:</span>
            ${PRESETS.map(([l], i) => html`<button type="button" class="chip" data-preset="${i}">+ ${l}</button>`)}
          </div>
        </div>

        <div class="actions">
          <button class="btn primary" type="submit">${id ? 'Save changes' : 'Add item'}</button>
          ${id ? html`
            <button class="btn" type="button" id="renewed">${isExpiry || !f.cycle_unit ? 'Renewed — set new date' : 'Mark as renewed'}</button>
            <span class="spacer"></span>
            <button class="btn ghost" type="button" id="archive">${f.archived ? 'Unarchive' : 'Archive'}</button>
            <button class="btn danger" type="button" id="delete">Delete</button>` : ''}
        </div>
      </form>
    `, 'home');
    bind();
  };

  // Read the form inputs back into `f`.
  const collect = () => {
    const form = $('#item-form');
    const val = n => form.elements[n]?.value;
    f.name = val('name') ?? f.name;
    f.category = val('category') ?? f.category;
    f.due_date = val('due_date') ?? f.due_date;
    f.domain = val('domain') ?? f.domain;
    f.logo_url = val('logo_url') ?? f.logo_url;
    f.reference = val('reference') ?? f.reference;
    f.notes = val('notes') ?? f.notes;
    if (form.elements.cycle_unit) {
      f.cycle_unit = val('cycle_unit') || null;
      f.cycle_count = Number(val('cycle_count')) || 1;
      f.cost = val('cost');
      f.currency = (val('currency') || 'USD').toUpperCase();
      f.auto_renew = form.elements.auto_renew.checked;
    }
    $$('.rule').forEach(row => {
      const r = f.reminders[Number(row.dataset.i)];
      r.lead_days = Number($('[data-k=lead_days]', row).value) || 0;
      r.repeat_days = Number($('[data-k=repeat_days]', row).value) || 0;
      r.push = $('[data-k=push]', row).checked;
      r.email = $('[data-k=email]', row).checked;
    });
  };

  const applyCategory = (cat) => {
    const c = cats[cat];
    f.kind = c.kind;
    if (!rulesTouched) f.reminders = c.rules.map(r => ({ ...r, push: true, email: true }));
    if (c.kind === 'expiry') { f.cycle_unit = null; f.auto_renew = false; }
    else if (!f.cycle_unit) { f.cycle_unit = 'month'; f.auto_renew = true; }
  };

  const refreshLogo = () => {
    $('#logo-preview').innerHTML = logo({ ...f, domain: normalizeDomain(f.domain) }, 'lg').s;
  };

  const bind = () => {
    const form = $('#item-form');

    form.elements.name.addEventListener('input', () => {
      collect();
      const svc = state.config.services.find(s => s.name.toLowerCase() === f.name.trim().toLowerCase());
      if (!svc) return;
      if (!f.domain) { f.domain = svc.domain; form.elements.domain.value = svc.domain; refreshLogo(); }
      if (!categoryTouched && svc.category !== f.category) {
        f.category = svc.category;
        applyCategory(svc.category);
        if (svc.cycle_unit && cats[svc.category].kind === 'renewal') f.cycle_unit = svc.cycle_unit;
        draw();
        $('#item-form').elements.name.focus();
      }
    });
    form.elements.category.addEventListener('change', () => {
      collect();
      categoryTouched = true;
      applyCategory(f.category);
      draw();
    });
    $$('[data-kind]').forEach(b => b.addEventListener('click', () => {
      collect();
      f.kind = b.dataset.kind;
      if (f.kind === 'expiry') { f.cycle_unit = null; f.auto_renew = false; }
      else if (!f.cycle_unit) { f.cycle_unit = 'month'; f.auto_renew = true; }
      draw();
    }));
    form.elements.cycle_unit?.addEventListener('change', () => { collect(); draw(); });
    form.elements.domain.addEventListener('change', () => { collect(); refreshLogo(); });
    form.elements.logo_url.addEventListener('change', () => { collect(); refreshLogo(); });
    form.elements.due_date.addEventListener('change', () => { collect(); updateSummaries(); });
    $('#rules').addEventListener('input', () => { rulesTouched = true; collect(); updateSummaries(); });
    $$('[data-remove]').forEach(b => b.addEventListener('click', () => {
      collect(); rulesTouched = true;
      f.reminders.splice(Number(b.dataset.remove), 1);
      draw();
    }));
    $$('[data-preset]').forEach(b => b.addEventListener('click', () => {
      collect(); rulesTouched = true;
      f.reminders.push({ ...PRESETS[Number(b.dataset.preset)][1], push: true, email: true });
      draw();
    }));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      collect();
      const body = { ...f, domain: f.domain || null, logo_url: f.logo_url || null, cost: f.cost === '' ? null : f.cost };
      try {
        await api(id ? `/api/items/${id}` : '/api/items', { method: id ? 'PUT' : 'POST', body });
        await loadItems();
        toast(id ? 'Saved' : `Added ${f.name}`);
        location.hash = '#/';
      } catch (err) {
        $('#err').innerHTML = html`<div class="error">${err.message}</div>`.s;
        window.scrollTo(0, 0);
      }
    });

    $('#delete')?.addEventListener('click', async () => {
      if (!confirm(`Delete "${item.name}"? This can't be undone.`)) return;
      await api(`/api/items/${id}`, { method: 'DELETE' });
      await loadItems();
      toast('Deleted');
      location.hash = '#/';
    });
    $('#archive')?.addEventListener('click', async () => {
      await api(`/api/items/${id}`, { method: 'PUT', body: { archived: !item.archived } });
      await loadItems();
      toast(item.archived ? 'Restored' : 'Archived — no more reminders');
      location.hash = '#/';
    });
    $('#renewed')?.addEventListener('click', async () => {
      let body = {};
      if (item.kind === 'expiry' || !item.cycle_unit) {
        const next = prompt('New expiry / due date (YYYY-MM-DD):', addDays(item.due_date, 365 * (item.category === 'passport' ? 10 : 1)));
        if (!next) return;
        body = { due_date: next.trim() };
      }
      try {
        const { item: updated } = await api(`/api/items/${id}/renewed`, { method: 'POST', body });
        await loadItems();
        toast(`Next date: ${fmtDate(updated.due_date)}`);
        renderItemForm(id);
      } catch (err) {
        toast(err.message);
      }
    });
  };

  const updateSummaries = () => {
    $$('.rule').forEach(row => {
      $('.rule-summary', row).textContent = ruleSummary(f.reminders[Number(row.dataset.i)], f.due_date);
    });
  };

  draw();
}

function daysBetween(a, b) {
  const p = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((p(b) - p(a)) / 86400000);
}

function normalizeDomain(s) {
  if (!s) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s.trim()) ? s.trim() : `https://${s.trim()}`);
    return u.hostname.includes('.') ? u.hostname.toLowerCase() : null;
  } catch { return null; }
}

function guessCurrency() {
  const region = (navigator.language || 'en-US').split('-')[1];
  const map = { US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD', NZ: 'NZD', IN: 'INR', JP: 'JPY', CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK' };
  const euro = ['DE', 'FR', 'ES', 'IT', 'NL', 'IE', 'BE', 'AT', 'PT', 'FI', 'GR', 'LU', 'SK', 'SI', 'EE', 'LV', 'LT', 'MT', 'CY', 'HR'];
  return map[region] || (euro.includes(region) ? 'EUR' : 'USD');
}

// ---------- push ----------

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function b64ToBytes(b64) {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings.');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(state.config.vapidPublicKey) });
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
}

async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
  await sub.unsubscribe();
}

// ---------- settings ----------

async function renderSettings() {
  const u = state.user;
  const sub = await currentSubscription().catch(() => null);
  const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [u.timezone];
  if (!zones.includes(u.timezone)) zones.unshift(u.timezone);

  let pushBlock;
  if (!pushSupported()) {
    pushBlock = isIos() && !isStandalone()
      ? html`<div class="notice">📱 <b>On iPhone/iPad:</b> tap the Share button, then <b>Add to Home Screen</b>. Open the app from your home screen and come back here to turn on push notifications.</div>`
      : html`<p class="hint">This browser doesn't support push notifications.</p>`;
  } else if (sub) {
    pushBlock = html`<p>✅ Push is <b>on</b> for this device.</p>
      <div class="actions"><button class="btn" id="push-test">Send test push</button><button class="btn ghost" id="push-off">Turn off on this device</button></div>`;
  } else {
    pushBlock = html`<p class="hint">Get reminders as notifications on this device. Turn it on for each phone or computer you use.</p>
      <div class="actions"><button class="btn primary" id="push-on">Enable push on this device</button></div>`;
  }

  shell(html`
    <h1>Settings</h1>
    <p class="sub">Signed in as ${u.email}</p>
    <div id="err"></div>

    <div class="card">
      <h3>Push notifications</h3>
      ${pushBlock}
      <label class="check" style="margin-top:12px"><input type="checkbox" id="push_enabled" ${u.push_enabled ? 'checked' : ''}> Send push reminders</label>
    </div>

    <div class="card">
      <h3>Email</h3>
      ${state.config.emailConfigured ? '' : html`<div class="notice">The server has no SMTP settings yet, so emails are only written to the server log. See the README to set up email.</div>`}
      <div class="grid">
        <label class="check full"><input type="checkbox" id="email_enabled" ${u.email_enabled ? 'checked' : ''}> Send email reminders</label>
        <label class="field full">Send reminders to <input type="email" id="notify_email" value="${u.notify_email || ''}" placeholder="${u.email}"></label>
      </div>
      <div class="actions"><button class="btn" id="email-test">Send test email</button></div>
    </div>

    <div class="card">
      <h3>Timing</h3>
      <div class="grid">
        <label class="field">Send reminders at
          <select id="notify_hour">${Array.from({ length: 24 }, (_, h) => html`<option value="${h}" ${u.notify_hour === h ? 'selected' : ''}>${new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}</option>`)}</select>
        </label>
        <label class="field">Time zone
          <select id="timezone">${zones.map(z => html`<option ${z === u.timezone ? 'selected' : ''}>${z}</option>`)}</select>
        </label>
      </div>
      <p class="hint">Reminders are checked once a day at this time. How far ahead and how often is set per item.</p>
    </div>

    <div class="card">
      <h3>Account</h3>
      <div class="grid">
        <label class="field full">Name <input type="text" id="name" value="${u.name}"></label>
        <label class="field">Current password <input type="password" id="current_password" autocomplete="current-password"></label>
        <label class="field">New password <input type="password" id="new_password" autocomplete="new-password" minlength="8"></label>
      </div>
    </div>

    <div class="actions">
      <button class="btn primary" id="save">Save settings</button>
      <span class="spacer"></span>
      <a class="btn" href="/api/export" download>Export data</a>
      <button class="btn ghost" id="logout">Sign out</button>
    </div>
  `, 'settings');

  const showErr = err => { $('#err').innerHTML = html`<div class="error">${err.message}</div>`.s; window.scrollTo(0, 0); };

  $('#push-on')?.addEventListener('click', async () => {
    try { await enablePush(); toast('Push enabled on this device'); renderSettings(); } catch (err) { showErr(err); }
  });
  $('#push-off')?.addEventListener('click', async () => {
    try { await disablePush(); toast('Push turned off on this device'); renderSettings(); } catch (err) { showErr(err); }
  });
  $('#push-test')?.addEventListener('click', async () => {
    const r = await api('/api/notify/test', { method: 'POST', body: { channel: 'push' } });
    toast(r.push ? `Sent to ${r.push} device${r.push === 1 ? '' : 's'}` : 'No devices received it — try re-enabling push');
  });
  $('#email-test').addEventListener('click', async () => {
    const r = await api('/api/notify/test', { method: 'POST', body: { channel: 'email' } });
    toast(r.email ? (state.config.emailConfigured ? 'Test email sent' : 'Written to server log (SMTP not set up)') : `Email failed: ${r.emailError || 'unknown error'}`);
  });
  $('#save').addEventListener('click', async () => {
    const body = {
      name: $('#name').value,
      timezone: $('#timezone').value,
      notify_hour: Number($('#notify_hour').value),
      email_enabled: $('#email_enabled').checked,
      push_enabled: $('#push_enabled').checked,
      notify_email: $('#notify_email').value,
    };
    if ($('#new_password').value) {
      body.new_password = $('#new_password').value;
      body.current_password = $('#current_password').value;
    }
    try {
      state.user = (await api('/api/me', { method: 'PUT', body })).user;
      toast('Settings saved');
      renderSettings();
    } catch (err) { showErr(err); }
  });
  $('#logout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    if ('caches' in window) await caches.delete('shell-v1').catch(() => {});
    state.user = null;
    state.items = [];
    location.hash = '#/login';
    route();
  });
}

// ---------- boot ----------

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(err => console.warn('SW registration failed', err));
  try {
    state.config = await api('/api/config');
  } catch {
    $('#app').innerHTML = '<div class="boot">Can’t reach the server. Check your connection and reload.</div>';
    return;
  }
  try {
    state.user = (await api('/api/me')).user;
    await loadItems();
  } catch (err) {
    if (err.status !== 401) console.warn(err);
    state.user = null;
  }
  route();
}

boot();
