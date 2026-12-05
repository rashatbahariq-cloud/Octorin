import { h, table, sBadge, modal, guard, formEl, badge, toast, errMsg } from '../lib/ui.js';
import { dt } from '../lib/i18n.js';

export async function users({ api, t, lang }) {
  const [ref, st] = await Promise.all([api.get('/api/ref'), api.get('/api/stations')]);
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/users');
    out.replaceChildren(table([{ label: t('login.user'), render: (r) => h('span', { class: 'ltr' }, r.username) }, { label: t('f.name'), render: (r) => [r.full_name, r.is_demo ? badge('DEMO', 'warn') : null] }, { label: t('u.roles'), key: 'roles' }, { label: 'MFA', render: (r) => r.mfa_enabled ? badge('✓', 'ok') : '—' }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: '', render: (r) => h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.put(`/api/users/${r.id}/status`, { status: r.status === 'active' ? 'disabled' : 'active' }), t('common.saved')); load(); } }, r.status === 'active' ? t('u.disable') : t('u.enable')) }], rows));
  }
  function add() {
    const f = formEl([{ name: 'fullName', label: t('f.name'), required: true }, { name: 'username', label: t('login.user'), required: true, dir: 'ltr' }, { name: 'password', label: t('login.pass'), type: 'password', required: true }, { name: 'role', label: t('u.role'), type: 'select', options: ref.roles.filter((r) => r.app === 'staff').map((r) => ({ v: r.code, l: lang === 'ar' ? r.name_ar : r.name_en })) },
      { name: 'stationId', label: t('f.station'), type: 'select', optional: true, options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'governorateId', label: t('f.gov'), type: 'select', optional: true, options: ref.governorates.map((g) => ({ v: g.id, l: lang === 'ar' ? g.name_ar : g.name_en })) }, { name: 'phone', label: t('f.phone'), dir: 'ltr' }, { name: 'email', label: 'Email', dir: 'ltr', type: 'email' }]);
    modal(t('u.add'), h('div', {}, f.el, h('p', { class: 'muted' }, t('u.mfaNote'))), [{ label: t('common.save'), cls: 'pri', run: async () => { const v = f.values(); const role = v.role; delete v.role; const x = await guard(() => api.post('/api/users', { ...v, roleCodes: [role] }), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  await load();
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.users')), h('button', { class: 'btn gold', onclick: add }, '+ ', t('u.add'))), out);
}

export async function devices({ api, t }) {
  const out = h('div', {});
  async function load() { const rows = await api.get('/api/devices'); out.replaceChildren(table([{ label: t('dv.label'), render: (r) => r.label || '—' }, { label: 'UID', render: (r) => h('code', { class: 'ltr', style: 'font-size:.72rem' }, r.device_uid) }, { label: t('dv.lastUser'), key: 'last_user' }, { label: t('f.status'), render: (r) => sBadge(r.status) },
    { label: '', render: (r) => r.status !== 'revoked' ? h('button', { class: 'btn sm bad', onclick: async () => { if (confirm(t('dv.confirm'))) { await guard(() => api.post(`/api/devices/${r.id}/revoke`), t('common.saved')); load(); } } }, t('dv.revoke')) : '' }], rows)); }
  await load();
  return h('div', {}, h('h1', {}, t('nav.devices')), h('p', { class: 'muted' }, t('dv.help')), out);
}

export async function settings({ api, t }) {
  const rows = await api.get('/api/settings');
  return h('div', {}, h('h1', {}, t('nav.settings')), table([{ label: t('set.key'), render: (r) => h('code', { class: 'ltr' }, r.key) }, { label: t('set.value'), render: (r) => { const i = h('input', { value: typeof r.value === 'string' ? r.value : JSON.stringify(r.value), dir: 'ltr' }); i.addEventListener('change', async () => { let v = i.value; try { v = JSON.parse(i.value); } catch {} await guard(() => api.put(`/api/settings/${r.key}`, { value: v }), t('common.saved')); }); return i; } }], rows));
}

export async function audit({ api, t }) {
  const rows = await api.get('/api/audit?limit=300');
  const v = h('span', {});
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.audit')), h('div', { class: 'row' }, v, h('button', { class: 'btn', onclick: async () => { const r = await guard(() => api.get('/api/audit/verify')); if (r) v.replaceChildren(badge(r.ok ? `✓ ${t('au.intact')} (${r.checked})` : `✗ ${t('au.broken')} #${r.brokenAt}`, r.ok ? 'ok' : 'bad')); } }, t('au.verify')))),
    table([{ label: '#', key: 'id' }, { label: t('f.date'), render: (r) => dt(r.ts) }, { label: t('au.roles'), key: 'actor_roles' }, { label: t('au.action'), key: 'action' }, { label: t('au.entity'), render: (r) => `${r.entity || ''} ${r.entity_id || ''}` }, { label: 'IP', key: 'ip' }, { label: t('f.details'), render: (r) => h('code', { style: 'font-size:.7rem' }, JSON.stringify(r.data).slice(0, 140)) }], rows));
}

export async function account({ api, t, user }) {
  const f = formEl([{ name: 'current', label: t('ac.current'), type: 'password' }, { name: 'next', label: t('ac.next'), type: 'password' }]);
  return h('div', {}, h('h1', {}, t('nav.account')), h('div', { class: 'card' }, h('p', {}, h('b', {}, user.fullName), ' · ', h('span', { class: 'ltr' }, user.username)), h('p', { class: 'muted' }, user.roles.map((r) => r.name_ar + ' / ' + r.name_en).join(' · ')), h('p', {}, 'MFA: ', user.mfaEnabled ? badge('✓', 'ok') : badge('—', 'warn'))),
    h('div', { class: 'card', style: 'margin-top:1rem' }, h('h2', {}, t('ac.change')), f.el, h('button', { class: 'btn pri', onclick: async () => { const x = await guard(() => api.post('/api/auth/password', f.values()), t('common.saved')); if (x) { localStorage.removeItem('mrs.staff.session'); location.reload(); } } }, t('common.save')), h('p', { class: 'muted' }, t('ac.note'))),
    h('button', { class: 'btn', style: 'margin-top:1rem', onclick: async () => { await api.post('/api/auth/logout').catch(() => {}); localStorage.removeItem('mrs.staff.session'); location.reload(); } }, t('act.logout')));
}

export async function roles({ api, t, lang }) {
  const m = await api.get('/api/roles');
  const out = h('div', {});
  const draw = () => {
    out.replaceChildren(...m.roles.map((r) => {
      const boxes = m.permissions.map((p) => {
        const cb = h('input', { type: 'checkbox' }); cb.checked = r.permissions.includes(p.code); cb.disabled = r.locked || p.code === 'driver.self';
        cb.addEventListener('change', () => { r.permissions = cb.checked ? [...r.permissions, p.code] : r.permissions.filter((x) => x !== p.code); r._dirty = true; save.disabled = false; });
        return h('label', { class: 'row', style: 'gap:.4rem;align-items:center;padding:.15rem 0' }, cb, h('code', { class: 'ltr' }, p.code), h('span', { class: 'muted', style: 'font-size:.78rem' }, p.description));
      });
      const save = h('button', { class: 'btn pri', disabled: true, onclick: async () => {
        if (!confirm(t('rl.confirm', { role: lang === 'ar' ? r.name_ar : r.name_en }))) return;
        const ok = await guard(() => api.put(`/api/roles/${r.code}/permissions`, { permissions: r.permissions }), t('common.saved'));
        if (ok) save.disabled = true;
      } }, t('common.save'));
      return h('details', { class: 'card' }, h('summary', {}, h('b', {}, lang === 'ar' ? r.name_ar : r.name_en), ' ', h('code', { class: 'ltr' }, r.code), ' ', r.locked ? badge(t('rl.locked'), 'warn') : badge(String(r.permissions.length), 'info')),
        h('div', { style: 'margin-top:.6rem' }, ...boxes), r.locked ? h('p', { class: 'muted' }, t('rl.lockedHelp')) : h('div', { class: 'row', style: 'margin-top:.6rem' }, save));
    }));
  };
  draw();
  return h('div', {}, h('h1', {}, t('nav.roles')), h('p', { class: 'muted' }, t('rl.help')), out);
}

export async function contracts({ api, t, lang, can }) {
  const out = h('div', {});
  const canEdit = can('contracts.manage');
  const openWin = (html) => { const w = window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank'); if (!w) toast(t('rp.popup'), 'bad'); };
  async function list() {
    const rows = await api.get('/api/contracts');
    out.replaceChildren(h('p', { class: 'muted' }, t('ct.help')), ...rows.map((c) => h('div', { class: 'card' },
      h('div', { class: 'row sb' }, h('div', {}, h('b', {}, lang === 'ar' ? c.title_ar : c.title_en), h('div', { class: 'muted', style: 'font-size:.8rem' }, t('ct.meta', { v: c.version, n: Number(c.placeholders) }), c.updated_by ? ' · ' + c.updated_by : '')),
        h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: async () => { const html = await guard(() => api.raw('GET', `/api/contracts/${c.code}/print?lang=${lang}`)); if (html) openWin(html); } }, t('ct.print')), canEdit ? h('button', { class: 'btn sm pri', onclick: () => edit(c.code) }, t('ct.edit')) : null)))));
  }
  async function edit(code) {
    const c = await api.get(`/api/contracts/${code}`);
    const ta = h('textarea', { rows: 22, style: 'width:100%;font-family:ui-monospace,Consolas,monospace;font-size:.85rem;line-height:1.6', dir: 'auto' }); ta.value = c.body;
    const ti = h('input', { value: c.title_ar }), te = h('input', { value: c.title_en, dir: 'ltr' }), note = h('input', { placeholder: t('ct.note') });
    const hist = h('div', {}, ...c.versions.map((v) => h('div', { class: 'row sb', style: 'padding:.25rem 0;border-bottom:1px solid var(--line)' }, h('span', {}, 'v' + v.version + ' · ' + dt(v.edited_at) + (v.edited_by ? ' · ' + v.edited_by : '') + (v.note ? ' · ' + v.note : '')),
      v.version === c.version ? badge(t('ct.current'), 'ok') : h('button', { class: 'btn sm', onclick: () => { ta.value = v.body; ti.value = v.title_ar; te.value = v.title_en; toast(t('ct.loaded', { v: v.version }), 'ok'); } }, t('ct.load')))));
    const body = h('div', {}, h('label', {}, t('ct.titleAr')), ti, h('label', {}, t('ct.titleEn')), te, h('label', {}, t('ct.text')), ta, h('p', { class: 'muted', style: 'font-size:.8rem' }, t('ct.syntax')), note, h('details', { style: 'margin-top:.6rem' }, h('summary', {}, t('ct.history')), hist));
    modal(lang === 'ar' ? c.title_ar : c.title_en, body, [
      { label: t('ct.preview'), run: async () => { const html = await guard(() => api.raw('POST', `/api/contracts/${code}/preview`, { titleAr: ti.value, titleEn: te.value, body: ta.value, lang })); if (html) openWin(html); return false; } },
      { label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.put(`/api/contracts/${code}`, { titleAr: ti.value, titleEn: te.value, body: ta.value, note: note.value, baseVersion: c.version }), t('common.saved')); if (x) { list(); return true; } return false; } },
      { label: t('ct.reset'), cls: 'bad', run: async () => { if (!confirm(t('ct.resetConfirm'))) return false; const x = await guard(() => api.post(`/api/contracts/${code}/reset`), t('common.saved')); if (x) { list(); return true; } return false; } },
      { label: t('common.cancel') }]);
  }
  await list();
  return h('div', {}, h('h1', {}, t('nav.contracts')), out);
}
