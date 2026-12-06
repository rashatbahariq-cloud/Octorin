import { makeApi, session, saveSession, deviceUid } from './lib/api.js';
import { applyTexts, init, t, setLang, getLang, stored, num, dt } from './lib/i18n.js';
import { h, toast, errMsg, modal, sBadge, brandHero } from './lib/ui.js';
import { dict, LANGS } from './lang/driver.js';

const APP = 'driver';
const codes = LANGS.map((l) => l.code);
init(dict, { initial: stored(APP, codes, 'ar') });
const theme = localStorage.getItem('mrs.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
applyTexts(APP, () => render());
document.documentElement.dataset.theme = theme;

const api = makeApi(APP, { onUnauthorized: () => { saveSession(APP, null); render(); } });
const root = document.getElementById('app');
let tab = 'home', online = navigator.onLine, timer = null;
addEventListener('online', () => { online = true; render(); }); addEventListener('offline', () => { online = false; render(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

async function changeLang(code) {
  setLang(code);
  if (session(APP)?.token) api.put('/api/auth/language', { language: code }).catch(() => {});
  render();
}

// The language button is always visible and one tap away — drivers can switch between all six UN languages at any time.
function langButton() {
  return h('button', { class: 'btn gold', id: 'langbtn', 'aria-label': t('lang.title'), onclick: () => {
    const m = modal('🌐 ' + t('lang.title'), h('div', { class: 'grid g2' }, LANGS.map((l) =>
      h('button', { class: 'btn ' + (l.code === getLang() ? 'pri' : ''), lang: l.code, style: 'font-size:1.1rem;min-height:52px', onclick: () => { m.close(); changeLang(l.code); } }, l.name))));
  } }, '🌐 ', LANGS.find((l) => l.code === getLang())?.name);
}
function topbar(logged) {
  return h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('img', { src: '/assets/brand/logo.png', alt: '' }), h('div', {}, h('b', {}, t('app.name')), h('small', {}, 'المرساة الذهبية للتجارة العامة – UN'))),
    h('span', { class: 'sp' }), h('span', { class: 'chip' }, h('span', { class: 'dot ' + (online ? 'on' : 'off') }), online ? t('conn.online') : t('conn.offline')),
    langButton(),
    h('button', { 'aria-label': t('theme.toggle'), onclick: () => { const n = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; localStorage.setItem('mrs.theme', n); } }, '◐'),
    logged ? h('button', { onclick: async () => { await api.post('/api/auth/logout').catch(() => {}); saveSession(APP, null); render(); } }, t('act.logout')) : null);
}

function pwView() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password', dir: 'ltr' }), nw = h('input', { type: 'password', autocomplete: 'new-password', dir: 'ltr' }), cf = h('input', { type: 'password', autocomplete: 'new-password', dir: 'ltr' });
  const go = async (e) => {
    e.preventDefault();
    if (nw.value !== cf.value) return toast(t('pw.mismatch'), 'bad');
    try { await api.post('/api/auth/password', { current: cur.value, next: nw.value }); saveSession(APP, { ...session(APP), mustChange: false }); toast(t('pw.done'), 'ok'); render(); }
    catch (err) { toast(errMsg(err), 'bad'); }
  };
  const fld = (label, input) => h('div', { class: 'fld' }, h('label', {}, label), input);
  return h('div', { class: 'login' }, h('form', { class: 'card', onsubmit: go }, h('h1', {}, t('pw.title')), h('p', {}, t('pw.help')),
    fld(t('pw.current'), cur), fld(t('pw.new'), nw), fld(t('pw.confirm'), cf), h('button', { class: 'btn pri', style: 'width:100%' }, t('pw.save'))));
}

function loginView() {
  const u = h('input', { autocomplete: 'username', autocapitalize: 'none', dir: 'ltr' }), p = h('input', { type: 'password', autocomplete: 'current-password', dir: 'ltr' });
  const go = async (e) => {
    e?.preventDefault();
    try {
      const r = await api.post('/api/auth/login', { username: u.value.trim(), password: p.value, deviceUid: deviceUid(), app: 'driver', deviceLabel: navigator.userAgent.slice(0, 60) });
      saveSession(APP, { token: r.token, user: r.user, mustChange: !!r.mustChangePassword });
      if (r.user.language && codes.includes(r.user.language) && !localStorage.getItem('mrs.lang.driver')) setLang(r.user.language);
      render();
    } catch (err) {
      toast(({ INVALID_CREDENTIALS: t('login.wrong'), ACCOUNT_LOCKED: t('login.locked'), WRONG_APP: t('login.wrongapp') })[err.code] || errMsg(err) || t('err.generic'), 'bad');
    }
  };
  return h('div', { class: 'login' }, brandHero(), h('form', { class: 'card', onsubmit: go }, h('h1', {}, t('login.title')),
    h('div', { class: 'fld' }, h('label', {}, t('login.user')), u), h('div', { class: 'fld' }, h('label', {}, t('login.pass')), p),
    h('button', { class: 'btn pri', style: 'width:100%' }, t('login.submit'))));
}

const left = (iso) => { const s = Math.max(0, Math.floor((new Date(iso) - Date.now()) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

async function homeView(box) {
  let list = [];
  try { list = await api.get('/api/driver/pending'); } catch (e) { if (!e.offline) toast(errMsg(e), 'bad'); }
  box.replaceChildren(h('h2', {}, t('home.pending')), list.length ? h('div', { class: 'grid' }, list.map((x) => h('div', { class: 'card' },
    h('div', { class: 'row sb' }, h('b', { class: 'ltr' }, x.tx_no), x.source === 'offline' ? h('span', { class: 'badge info' }, t('tx.offline')) : null),
    h('p', {}, `${t('tx.station')}: `, h('b', {}, getLang() === 'ar' ? x.st_ar : x.st_en), h('br'), `${t('tx.vehicle')}: `, h('b', { class: 'ltr' }, x.plate_no), h('br'),
      `${t('tx.fuel')}: `, h('b', {}, getLang() === 'ar' ? x.f_ar : x.f_en), h('br'), `${t('tx.liters')}: `, h('b', {}, num(x.liters)), h('br'), `${t('tx.amount')}: `, h('b', {}, `${num(x.value)} ${x.currency}`), h('br'), h('span', { class: 'muted' }, dt(x.occurred_at))),
    x.code ? h('div', {}, h('div', { class: 'muted' }, t('code.title')), h('div', { class: 'big ltr' }, x.code), h('p', { class: 'muted' }, t('code.hint')), h('p', { class: 'muted' }, `${t('code.expires')} `, h('b', { class: 'ltr' }, left(x.expires_at)))) : null,
    h('div', { class: 'row' }, x.source === 'offline' || !x.code ? h('button', { class: 'btn pri', onclick: () => decide(x, 'approve') }, t('act.approve')) : null,
      h('button', { class: 'btn bad', onclick: () => decide(x, 'reject') }, t('act.reject')))))) : h('div', { class: 'card muted' }, t('home.none')),
    h('button', { class: 'btn', style: 'margin-top:1rem', onclick: render }, '↻ ', t('act.refresh')));
}
async function decide(x, decision) {
  try { await api.post(`/api/driver/${x.id}/decision`, { decision }); toast(decision === 'approve' ? t('done.approved') : t('done.rejected'), 'ok'); render(); } catch (e) { toast(errMsg(e) || t('err.generic'), 'bad'); }
}
async function historyView(box) {
  const rows = await api.get('/api/driver/history').catch((e) => { toast(errMsg(e), 'bad'); return []; });
  box.replaceChildren(h('h2', {}, t('nav.history')), h('div', { class: 'grid' }, rows.map((x) => h('div', { class: 'card' },
    h('div', { class: 'row sb' }, h('b', { class: 'ltr' }, x.tx_no), sBadge(x.status)),
    h('div', {}, h('span', { class: 'ltr' }, x.plate_no), ' · ', getLang() === 'ar' ? x.st_ar : x.st_en, ' · ', getLang() === 'ar' ? x.f_ar : x.f_en),
    h('div', {}, `${num(x.liters)} L · ${num(x.value)} ${x.currency}`), h('div', { class: 'muted' }, dt(x.occurred_at)),
    x.status === 'approved' ? h('button', { class: 'btn sm', style: 'margin-top:.4rem', onclick: () => dispute(x) }, t('act.dispute')) : null))));
}
function dispute(x) {
  const r = h('textarea', { rows: 4 });
  modal(`${t('act.dispute')} — ${x.tx_no}`, h('div', { class: 'fld' }, h('label', {}, t('dispute.reason')), r), [
    { label: t('act.send'), cls: 'pri', run: async () => { try { await api.post('/api/disputes', { txId: x.id, reason: r.value }); toast(t('dispute.sent'), 'ok'); } catch (e) { toast(errMsg(e), 'bad'); return false; } } },
    { label: t('act.cancel') }]);
}
async function vehiclesView(box) {
  const rows = await api.get('/api/driver/vehicles').catch(() => []);
  box.replaceChildren(h('h2', {}, t('nav.vehicles')), rows.length ? h('div', { class: 'grid' }, rows.map((v) => h('div', { class: 'card' }, h('b', { class: 'ltr' }, v.plate_no), h('div', { class: 'muted' }, `${t('veh.valid')} ${dt(v.valid_to)}`)))) : h('div', { class: 'card muted' }, t('veh.none')));
}

async function render() {
  clearInterval(timer);
  const s = session(APP);
  if (!s?.token) { root.replaceChildren(topbar(false), loginView()); return; }
  if (s.mustChange) { root.replaceChildren(topbar(true), pwView()); return; }
  const box = h('main', { class: 'content' });
  const nav = h('nav', { class: 'row', style: 'padding:.6rem 1rem;background:var(--surface);border-bottom:1px solid var(--line);position:sticky;top:60px;z-index:10' },
    [['home', 'nav.home'], ['history', 'nav.history'], ['vehicles', 'nav.vehicles']].map(([k, key]) => h('button', { class: 'btn ' + (tab === k ? 'pri' : ''), onclick: () => { tab = k; render(); } }, t(key))));
  root.replaceChildren(topbar(true), nav, box);
  await ({ home: homeView, history: historyView, vehicles: vehiclesView })[tab](box);
  if (tab === 'home') timer = setInterval(() => { if (online && !document.hidden) homeView(box); }, 8000);
}
render();
