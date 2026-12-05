import { t } from './i18n.js';
// DOM's replaceChildren() would print the literal text "null"/"false"; views legitimately return null for "nothing to show".
const _rc = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...kids) { return _rc.apply(this, kids.flat(Infinity).filter((k) => k != null && k !== false)); };
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; else if (k === 'value') el.value = v; else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function toast(msg, kind = '') { const el = h('div', { class: 'toast ' + kind, role: 'status' }, msg); document.body.append(el); setTimeout(() => el.remove(), kind === 'bad' ? 6500 : 3200); }
export function errMsg(e) { return e?.code ? `${t('err.' + e.code) === 'err.' + e.code ? (e.message || e.code) : t('err.' + e.code)}` : (e?.message || String(e)); }
export async function guard(fn, okMsg) { try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; } catch (e) { toast(errMsg(e), 'bad'); return undefined; } }

export function modal(title, body, actions = []) {
  const close = () => m.remove();
  const m = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', onclick: (e) => { if (e.target === m) close(); } },
    h('div', { class: 'card' }, h('div', { class: 'row sb' }, h('h2', {}, title), h('button', { class: 'btn sm', onclick: close, 'aria-label': t('common.close') }, '✕')), body,
      h('div', { class: 'row', style: 'margin-top:1rem' }, ...actions.map((a) => h('button', { class: 'btn ' + (a.cls || ''), onclick: async () => { const r = await a.run?.(); if (r !== false) close(); } }, a.label)))));
  document.body.append(m); m.querySelector('input,select,textarea')?.focus(); return { close, el: m };
}

/** fields: [{ name, label, type, options:[{v,l}], required, full, value, step }] → returns { el, values() } */
export function formEl(fields) {
  const inputs = {};
  const el = h('div', { class: 'form' }, fields.map((f) => {
    let inp;
    if (f.type === 'select') inp = h('select', { name: f.name }, (f.optional ? [h('option', { value: '' }, '—')] : []), (f.options || []).map((o) => h('option', { value: o.v }, o.l)));
    else if (f.type === 'textarea') inp = h('textarea', { name: f.name, rows: 3 });
    else inp = h('input', { name: f.name, type: f.type || 'text', step: f.step, inputmode: f.type === 'number' ? 'decimal' : f.inputmode, autocomplete: f.autocomplete || 'off', dir: f.dir });
    if (f.value != null) inp.value = f.value;
    inputs[f.name] = inp;
    return h('div', { class: 'fld' + (f.full ? ' full' : '') }, h('label', {}, f.label + (f.required ? ' *' : '')), inp);
  }));
  return { el, inputs, values() { const o = {}; for (const f of fields) { const v = inputs[f.name].value; if (v !== '') o[f.name] = v; } return o; } };
}

export function table(cols, rows, { empty = t('common.none') } = {}) {
  if (!rows?.length) return h('div', { class: 'card muted' }, empty);
  return h('div', { class: 'tw' }, h('table', {}, h('thead', {}, h('tr', {}, cols.map((c) => h('th', { class: c.num ? 'n' : '' }, c.label)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, cols.map((c) => h('td', { class: c.num ? 'n' : '' }, c.render ? c.render(r) : r[c.key] ?? '')))))));
}
export const badge = (text, kind = '') => h('span', { class: 'badge ' + kind }, text);
export const statusKind = (s) => ({ approved: 'ok', active: 'ok', applied: 'ok', closed: 'ok', matched: 'ok', settled: 'ok', rejected: 'bad', revoked: 'bad', disabled: 'bad', hold: 'bad', suspended: 'bad', inactive: 'bad', pending: 'warn', pending_review: 'warn', pending_otp: 'warn', pending_confirmation: 'warn', pending_approval: 'warn', open: 'warn', approval: 'warn', review: 'info', info: 'info', draft: '', variance: 'warn', decided: 'info', under_review: 'info' }[s] || '');
export const sBadge = (s) => badge(t('st.' + s) === 'st.' + s ? s : t('st.' + s), statusKind(s));
export async function sha256Hex(buf) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
export function download(name, text, type = 'text/plain') { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove(); }

/** Open a protected attachment: fetched with the Authorization header (tokens never appear in URLs), shown from a blob URL. */
export async function openAttachment(id) {
  const tok = JSON.parse(localStorage.getItem('mrs.staff.session') || '{}').token;
  const r = await fetch('/api/attachments/' + id, { headers: { Authorization: 'Bearer ' + tok } });
  if (!r.ok) return toast(errMsg({ message: 'Attachment unavailable' }), 'bad');
  window.open(URL.createObjectURL(await r.blob()), '_blank');
}

/** Branded sign-in header: company logo, bilingual name, gold rule, and (after load) the official contact e-mail. Shared by the staff and driver apps. */
export function brandHero() {
  const mail = h('a', { class: 'hero-mail ltr', href: '#' });
  mail.hidden = true;
  fetch('/api/public/config').then((r) => r.json()).then((c) => {
    if (c.company_email) { mail.textContent = '✉ ' + c.company_email; mail.href = 'mailto:' + c.company_email; mail.hidden = false; }
  }).catch(() => {});
  return h('div', { class: 'hero' },
    h('div', { class: 'hero-logo' }, h('img', { src: '/assets/brand/logo.png', alt: '' })),
    h('div', { class: 'hero-name', dir: 'rtl' }, 'المرساة الذهبية للتجارة العامة – UN'),
    h('div', { class: 'hero-name-en ltr' }, 'Al Marsaa Al Thahabia General Trading – UN'),
    h('div', { class: 'hero-rule' }, h('i', {})),
    mail);
}
