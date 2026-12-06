import { makeApi, session, saveSession, deviceUid } from './lib/api.js';
import { applyTexts, init, t, setLang, getLang, stored } from './lib/i18n.js';
import { h, toast, errMsg, modal, brandHero } from './lib/ui.js';
import { dict } from './lang/staff.js';
import * as sync from './lib/offline.js';

const APP = 'staff';
init(dict, { initial: stored(APP, ['ar', 'en'], 'ar') });
applyTexts(APP, () => { if (user) route(); });
document.documentElement.dataset.theme = localStorage.getItem('mrs.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

const root = document.getElementById('app');
const api = makeApi(APP, { onUnauthorized: () => { saveSession(APP, null); boot(); } });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// id → { perm: any-of, key, group, load: () => import(...) }
const ROUTES = [
  { id: 'dashboard', perm: ['reports.view', 'fuel.view'], mod: 'dashboard' },
  { id: 'station', perm: ['fuel.authorize'], mod: 'station', g: 'g.ops' },
  { id: 'offline', perm: ['offline.sync'], mod: 'offlineui', g: 'g.ops' },
  { id: 'permits', perm: ['offline.issue', 'offline.revoke'], mod: 'offlineui', fn: 'permits', g: 'g.ops' },
  { id: 'shifts', perm: ['shifts.manage'], mod: 'control', fn: 'shifts', g: 'g.ops' },
  { id: 'transactions', perm: ['fuel.view'], mod: 'transactions', g: 'g.ops' },
  { id: 'vehicles', perm: ['master.read'], mod: 'master', fn: 'vehicles', g: 'g.master' },
  { id: 'drivers', perm: ['master.read'], mod: 'master', fn: 'drivers', g: 'g.master' },
  { id: 'stations', perm: ['master.read'], mod: 'master', fn: 'stations', g: 'g.master' },
  { id: 'prices', perm: ['master.read'], mod: 'finance', fn: 'prices', g: 'g.finance' },
  { id: 'wallets', perm: ['master.read', 'finance.manage'], mod: 'finance', fn: 'wallets', g: 'g.finance' },
  { id: 'funding', perm: ['funding.create', 'funding.approve', 'finance.manage'], mod: 'finance', fn: 'funding', g: 'g.finance' },
  { id: 'accounting', perm: ['finance.manage', 'finance.approve'], mod: 'finance', fn: 'accounting', g: 'g.finance' },
  { id: 'cycles', perm: ['cycles.manage', 'cycles.approve'], mod: 'finance', fn: 'cycles', g: 'g.finance' },
  { id: 'clearing', perm: ['clearing.manage'], mod: 'finance', fn: 'clearing', g: 'g.finance' },
  { id: 'profit', perm: ['profit.view'], mod: 'finance', fn: 'profit', g: 'g.finance' },
  { id: 'approvals', perm: ['exceptions.approve', 'tx.correct.approve', 'funding.approve', 'prices.approve', 'contract.approve', 'visitor.approve', 'disputes.approve'], mod: 'control', fn: 'approvals', g: 'g.control' },
  { id: 'alerts', perm: ['alerts.view'], mod: 'control', fn: 'alerts', g: 'g.control' },
  { id: 'disputes', perm: ['disputes.create', 'disputes.decide', 'disputes.approve'], mod: 'control', fn: 'disputes', g: 'g.control' },
  { id: 'visitors', perm: ['visitor.create', 'visitor.approve'], mod: 'control', fn: 'visitors', g: 'g.control' },
  { id: 'reports', perm: ['reports.view'], mod: 'reports', g: 'g.control' },
  { id: 'users', perm: ['users.manage'], mod: 'admin', fn: 'users', g: 'g.admin' },
  { id: 'devices', perm: ['devices.manage'], mod: 'admin', fn: 'devices', g: 'g.admin' },
  { id: 'roles', perm: ['roles.manage'], mod: 'admin', fn: 'roles', g: 'g.admin' },
  { id: 'texts', perm: ['texts.manage'], mod: 'admin', fn: 'texts', g: 'g.admin' },
  { id: 'contracts', perm: ['contracts.manage', 'contract.approve'], mod: 'admin', fn: 'contracts', g: 'g.admin' },
  { id: 'settings', perm: ['settings.manage'], mod: 'admin', fn: 'settings', g: 'g.admin' },
  { id: 'audit', perm: ['audit.view'], mod: 'admin', fn: 'audit', g: 'g.admin' },
  { id: 'account', perm: [], mod: 'admin', fn: 'account' },
];

let user = null, online = navigator.onLine, pending = 0, syncState = 'idle';
const can = (p) => !p.length || p.some((x) => user?.permissions?.includes(x));
const go = (id) => { location.hash = '#/' + id; };
const ctx = () => ({ api, t, can: (p) => user.permissions.includes(p), user, go, lang: getLang() });

function connChip() {
  const s = !online ? ['off', t('conn.offline')] : syncState === 'syncing' ? ['sync', t('conn.syncing')] : syncState === 'conflict' ? ['bad', t('conn.conflict')] : pending ? ['sync', t('conn.pending', { n: pending })] : ['on', t('conn.online')];
  return h('span', { class: 'chip', id: 'conn', title: t('conn.title') }, h('span', { class: 'dot ' + s[0] }), s[1]);
}
function updateChip() { document.getElementById('conn')?.replaceWith(connChip()); }
addEventListener('online', () => { online = true; updateChip(); doSync(); }); addEventListener('offline', () => { online = false; updateChip(); });
async function doSync() {
  if (!user || !online || !can(['offline.sync'])) return;
  syncState = 'syncing'; updateChip();
  try { const r = await sync.flush(api); syncState = r.conflicts ? 'conflict' : 'idle'; if (r.sent) toast(t('offline.synced', { n: r.sent }), r.conflicts ? 'bad' : 'ok'); }
  catch { syncState = 'idle'; }
  pending = await sync.count(); updateChip();
}
setInterval(async () => { if (user) { pending = await sync.count(); if (online && pending) doSync(); updateChip(); } }, 15000);

function shell(main, routeId) {
  const visible = ROUTES.filter((r) => r.id !== 'account' && can(r.perm));
  let last = null; const items = [];
  for (const r of visible) { if (r.g && r.g !== last) { items.push(h('div', { class: 'grp' }, t(r.g))); last = r.g; } items.push(h('a', { href: '#/' + r.id, class: r.id === routeId ? 'on' : '', onclick: () => nav.classList.remove('open') }, t('nav.' + r.id))); }
  const nav = h('nav', { class: 'nav', 'aria-label': 'main' }, items);
  return h('div', { class: 'shell' },
    h('header', { class: 'top' }, h('button', { class: 'burger', 'aria-label': 'menu', onclick: () => nav.classList.toggle('open') }, '☰'),
      h('div', { class: 'brand' }, h('img', { src: '/assets/brand/logo.png', alt: '' }), h('div', {}, h('b', {}, 'المرساة الذهبية للتجارة العامة – UN'), h('small', {}, 'Al Marsaa Al Thahabia General Trading – UN'))),
      h('span', { class: 'sp' }), connChip(),
      h('select', { 'aria-label': t('common.language'), onchange: (e) => { setLang(e.target.value); api.put('/api/auth/language', { language: e.target.value }).catch(() => {}); route(); } },
        [['ar', 'العربية'], ['en', 'English']].map(([v, l]) => h('option', { value: v, selected: v === getLang() }, l))),
      h('button', { 'aria-label': t('common.theme'), onclick: () => { const n = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; localStorage.setItem('mrs.theme', n); } }, '◐'),
      h('button', { onclick: () => go('account') }, user.fullName)),
    h('div', { class: 'main' }, nav, h('main', { class: 'content', id: 'view' }, main)));
}

/** The screen a user lands on: the role's configured screen, else station console for fueling staff, else the first screen their permissions allow. */
function landing() {
  const L = ROUTES.find((r) => r.id === user.landing && can(r.perm)); if (L) return L.id;
  if (can(['fuel.authorize']) && !can(['reports.view'])) return 'station';
  return ROUTES.find((r) => r.id !== 'account' && can(r.perm))?.id;
}
async function route() {
  if (!user) return;
  const id = (location.hash.replace('#/', '') || '').split('?')[0] || landing() || 'account';
  const r = ROUTES.find((x) => x.id === id && (x.id === 'account' || can(x.perm)));
  if (!r) { root.replaceChildren(shell(h('div', { class: 'card' }, t('common.forbidden')), id)); return; }
  root.replaceChildren(shell(h('div', { class: 'muted' }, t('common.loading')), id));
  try {
    const m = await import(`./views/${r.mod}.js`);
    const el = await (m[r.fn || 'default'])(ctx());
    root.replaceChildren(shell(el, id));
  } catch (e) { root.replaceChildren(shell(h('div', { class: 'card' }, h('b', {}, t('common.error')), ' ', errMsg(e)), id)); }
}
addEventListener('hashchange', route);
window.__refresh = route;

function loginView() {
  const u = h('input', { autocomplete: 'username', dir: 'ltr', autocapitalize: 'none' }), p = h('input', { type: 'password', autocomplete: 'current-password', dir: 'ltr' }), c = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', dir: 'ltr', maxlength: 8 });
  const cWrap = h('div', { class: 'fld hidden' }, h('label', {}, t('login.totp')), c);
  const submit = async (e) => {
    e.preventDefault();
    try {
      const r = await api.post('/api/auth/login', { username: u.value.trim(), password: p.value, totp: c.value || undefined, deviceUid: deviceUid(), deviceLabel: navigator.userAgent.slice(0, 60), app: 'staff' });
      saveSession(APP, { token: r.token }); boot();
    } catch (err) {
      if (err.code === 'MFA_REQUIRED') { cWrap.classList.remove('hidden'); c.focus(); toast(t('login.needTotp')); return; }
      toast(errMsg(err), 'bad');
    }
  };
  return h('div', { class: 'login' }, h('div', { class: 'row', style: 'justify-content:end;margin-bottom:.5rem' }, h('select', { style: 'width:auto', onchange: (e) => { setLang(e.target.value); boot(); } }, [['ar', 'العربية'], ['en', 'English']].map(([v, l]) => h('option', { value: v, selected: v === getLang() }, l)))),
    brandHero(),
    h('form', { class: 'card', onsubmit: submit },
      h('h1', {}, t('login.title')), h('div', { class: 'fld' }, h('label', {}, t('login.user')), u), h('div', { class: 'fld' }, h('label', {}, t('login.pass')), p), cWrap,
      h('button', { class: 'btn pri', style: 'width:100%' }, t('login.submit'))));
}

function pwView() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password', dir: 'ltr' }), nw = h('input', { type: 'password', autocomplete: 'new-password', dir: 'ltr' }), cf = h('input', { type: 'password', autocomplete: 'new-password', dir: 'ltr' });
  const go = async (e) => {
    e.preventDefault();
    if (nw.value !== cf.value) return toast(t('pw.mismatch'), 'bad');
    try { await api.post('/api/auth/password', { current: cur.value, next: nw.value }); toast(t('pw.done'), 'ok'); boot(); } catch (err) { toast(errMsg(err), 'bad'); }
  };
  const fld = (label, input) => h('div', { class: 'fld' }, h('label', {}, label), input);
  return h('div', { class: 'login' }, h('form', { class: 'card', onsubmit: go }, h('h1', {}, t('pw.title')), h('p', {}, t('pw.help')),
    fld(t('ac.current'), cur), fld(t('ac.next'), nw), fld(t('pw.confirm'), cf), h('button', { class: 'btn pri', style: 'width:100%' }, t('common.save'))));
}

async function enrollView() {
  const r = await api.post('/api/auth/mfa/enroll');
  const code = h('input', { inputmode: 'numeric', dir: 'ltr', maxlength: 8 });
  return h('div', { class: 'login' }, h('div', { class: 'card' }, h('h1', {}, t('mfa.title')), h('p', {}, t('mfa.help')),
    h('div', { class: 'fld' }, h('label', {}, t('mfa.secret')), h('input', { readonly: true, dir: 'ltr', value: r.secret, onclick: (e) => e.target.select() })),
    h('div', { class: 'fld' }, h('label', {}, 'otpauth URI'), h('input', { readonly: true, dir: 'ltr', value: r.otpauth, onclick: (e) => e.target.select() })),
    h('div', { class: 'fld' }, h('label', {}, t('login.totp')), code),
    h('button', { class: 'btn pri', onclick: async () => { try { await api.post('/api/auth/mfa/confirm', { code: code.value }); boot(); } catch (e) { toast(errMsg(e), 'bad'); } } }, t('mfa.confirm'))));
}

async function boot() {
  const s = session(APP);
  if (!s?.token) { user = null; root.replaceChildren(loginView()); return; }
  try {
    const me = await api.get('/api/auth/me');
    user = me;
    if (me.mustChangePassword) { root.replaceChildren(pwView()); return; }
    if (me.scope === 'mfa_enroll') { root.replaceChildren(await enrollView()); return; }
    if (me.roles.some((r) => r.app === 'driver') && !me.roles.some((r) => r.app === 'staff')) { saveSession(APP, null); location.href = '/driver/'; return; }
    if (!['ar', 'en'].includes(getLang())) setLang('ar');
    pending = await sync.count(); route(); doSync();
  } catch (e) {
    if (e.offline) { // cached identity lets the station console open offline (permits stay PIN-protected)
      const cached = JSON.parse(localStorage.getItem('mrs.staff.me') || 'null'); if (cached) { user = cached; route(); return; }
    }
    saveSession(APP, null); root.replaceChildren(loginView());
  }
}
const origGet = api.get; api.get = async (u) => { const r = await origGet(u); if (u === '/api/auth/me') localStorage.setItem('mrs.staff.me', JSON.stringify(r)); return r; };
boot();
