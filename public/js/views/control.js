import { h, table, sBadge, modal, guard, formEl, badge } from '../lib/ui.js';
import { num, dt } from '../lib/i18n.js';

const reasonDlg = (t, title, fn, after, label) => { const f = formEl([{ name: 'reason', label: t('f.reason'), type: 'textarea', full: true, required: true }]); modal(title, f.el, [{ label: label || t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => fn(f.values().reason), t('common.saved')); if (x) { after?.(); return true; } return false; } }, { label: t('common.cancel') }]); };

export async function approvals({ api, t, can }) {
  const box = h('div', {});
  async function draw() {
    const parts = [];
    const sec = (title, el) => parts.push(h('h2', { style: 'margin-top:1.2rem' }, title), el);
    if (can('exceptions.approve')) {
      const held = await api.get('/api/fuel/transactions?status=pending_review');
      sec(t('ap.held'), table([{ label: t('f.txno'), render: (r) => h('span', { class: 'ltr' }, r.tx_no) }, { label: t('f.plate'), render: (r) => h('span', { class: 'ltr' }, r.plate_no) }, { label: t('f.station'), key: 'station' }, { label: t('st.actual'), num: true, render: (r) => num(r.liters) },
        { label: '', render: (r) => h('div', { class: 'row' }, h('button', { class: 'btn sm pri', onclick: () => reasonDlg(t, t('tx.approveException'), (reason) => api.post(`/api/fuel/${r.id}/exception`, { reason }), draw) }, t('tx.approveException')), h('button', { class: 'btn sm bad', onclick: () => reasonDlg(t, t('act.reject'), (reason) => api.post(`/api/fuel/${r.id}/reject`, { reason }), draw) }, t('act.reject'))) }], held, { empty: t('common.none') }));
      const conf = (await api.get('/api/sync/conflicts')).filter((c) => c.status === 'open');
      sec(t('ap.conflicts'), table([{ label: t('f.date'), render: (r) => dt(r.created_at) }, { label: t('off.permit'), render: (r) => h('span', { class: 'ltr' }, r.auth_no || '—') }, { label: t('f.reason'), key: 'reason' },
        { label: '', render: (r) => h('button', { class: 'btn sm', onclick: () => reasonDlg(t, t('ap.resolve'), (resolution) => api.post(`/api/sync/conflicts/${r.id}/resolve`, { resolution }), draw) }, t('ap.resolve')) }], conf, { empty: t('common.none') }));
    }
    if (can('funding.approve')) { const rows = (await api.get('/api/funding')).filter((f) => f.status === 'pending'); sec(t('nav.funding'), table([{ label: t('f.doc'), key: 'doc_no' }, { label: t('fu.funder'), key: 'funder' }, { label: t('f.station'), key: 'station_code' }, { label: t('fu.amount'), num: true, render: (r) => num(r.amount, 0) }, { label: '', render: (r) => dec(`/api/funding/${r.id}/decision`) }], rows, { empty: t('common.none') })); }
    if (can('prices.approve')) { const rows = (await api.get('/api/prices')).filter((f) => f.status === 'pending'); sec(t('nav.prices'), table([{ label: t('f.fuel'), key: 'fuel_code' }, { label: t('f.price'), num: true, render: (r) => num(r.price) }, { label: t('f.from'), render: (r) => dt(r.effective_from) }, { label: '', render: (r) => dec(`/api/prices/${r.id}/decision`) }], rows, { empty: t('common.none') })); }
    if (can('contract.approve')) { const rows = (await api.get('/api/wallets')).filter((w) => w.contract_status === 'pending_approval'); sec(t('nav.wallets'), table([{ label: t('f.station'), key: 'station_code' }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('w.model'), render: (r) => t('w.m.' + r.contract_model) }, { label: '', render: (r) => dec(`/api/wallets/${r.id}/contract-decision`) }], rows, { empty: t('common.none') })); }
    if (can('tx.correct.approve')) { const rows = (await api.get('/api/corrections')).filter((c) => c.status === 'pending'); sec(t('ap.corrections'), table([{ label: t('f.txno'), render: (r) => h('span', { class: 'ltr' }, r.tx_no) }, { label: t('f.kind'), key: 'kind' }, { label: t('f.reason'), key: 'reason' }, { label: '', render: (r) => dec(`/api/corrections/${r.id}/decision`) }], rows, { empty: t('common.none') })); }
    if (can('visitor.approve')) { const rows = (await api.get('/api/visitors')).filter((v) => v.status === 'pending'); sec(t('nav.visitors'), table([{ label: t('v.permitNo'), key: 'permit_no' }, { label: t('f.plate'), key: 'plate_no' }, { label: t('v.org'), key: 'org_name' }, { label: t('v.maxL'), num: true, render: (r) => num(r.max_liters) }, { label: '', render: (r) => dec(`/api/visitors/${r.id}/decision`) }], rows, { empty: t('common.none') })); }
    box.replaceChildren(...parts);
  }
  const dec = (url) => h('div', { class: 'row' }, h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(url, { approve: true }), t('common.saved')); draw(); } }, t('act.approve')), h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.post(url, { approve: false }), t('common.saved')); draw(); } }, t('act.reject')));
  await draw();
  return h('div', {}, h('h1', {}, t('nav.approvals')), h('p', { class: 'muted' }, t('ap.sod')), box);
}

export async function alerts({ api, t, can }) {
  const out = h('div', {}); let status = 'open';
  async function load() {
    const rows = await api.get('/api/alerts?status=' + status);
    out.replaceChildren(table([{ label: t('f.date'), render: (r) => dt(r.created_at) }, { label: t('f.rule'), render: (r) => [t('rule.' + r.rule_code) === 'rule.' + r.rule_code ? r.rule_code : t('rule.' + r.rule_code)] }, { label: t('f.severity'), render: (r) => sBadge(r.severity) }, { label: t('f.plate'), render: (r) => h('span', { class: 'ltr' }, r.plate_no || '—') }, { label: t('f.station'), render: (r) => r.station_code || '—' },
      { label: t('f.details'), render: (r) => h('code', { style: 'font-size:.72rem' }, JSON.stringify(r.details)) }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: '', render: (r) => r.status !== 'closed' && can('alerts.handle') ? h('button', { class: 'btn sm', onclick: () => { const f = formEl([{ name: 'status', label: t('f.status'), type: 'select', options: [{ v: 'acknowledged', l: t('st.acknowledged') }, { v: 'closed', l: t('st.closed') }] }, { name: 'notes', label: t('f.notes'), type: 'textarea', full: true, required: true }]); modal(t('al.handle'), h('div', {}, h('p', { class: 'muted' }, t('al.neutral')), f.el), [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.post(`/api/alerts/${r.id}/handle`, f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]); } }, t('al.handle')) : '' }], rows));
  }
  const sel = h('select', { onchange: (e) => { status = e.target.value; load(); } }, ['open', 'acknowledged', 'closed'].map((s) => h('option', { value: s }, t('st.' + s))));
  await load();
  return h('div', {}, h('h1', {}, t('nav.alerts')), h('p', { class: 'muted' }, t('al.neutral')), h('div', { style: 'max-width:220px;margin-bottom:.8rem' }, sel), out);
}

export async function disputes({ api, t, can }) {
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/disputes');
    out.replaceChildren(table([{ label: t('f.ref'), render: (r) => h('span', { class: 'ltr' }, r.ref_no) }, { label: t('f.txno'), render: (r) => h('span', { class: 'ltr' }, r.tx_no) }, { label: t('f.date'), render: (r) => dt(r.created_at) }, { label: t('f.reason'), key: 'reason' }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: t('dp.decision'), render: (r) => r.accountant_decision ? `${t('dp.' + r.accountant_decision)} — ${r.accountant_notes}` : '—' },
      { label: '', render: (r) => h('div', { class: 'row' },
        ['open', 'under_review'].includes(r.status) && can('disputes.decide') ? h('button', { class: 'btn sm', onclick: () => decide(r) }, t('dp.decide')) : null,
        r.status === 'decided' && can('disputes.approve') ? [h('button', { class: 'btn sm pri', onclick: () => approve(r, true) }, t('act.approve')), h('button', { class: 'btn sm', onclick: () => approve(r, false) }, t('act.reject'))] : null) }], rows));
  }
  function decide(r) {
    const f = formEl([{ name: 'decision', label: t('dp.decision'), type: 'select', options: [{ v: 'accept', l: t('dp.accept') }, { v: 'reject', l: t('dp.reject') }] }, { name: 'financialImpact', label: t('dp.impact'), type: 'number', step: '0.001' }, { name: 'operationalImpact', label: t('dp.opImpact') }, { name: 'notes', label: t('f.notes'), type: 'textarea', full: true, required: true }]);
    modal(`${t('dp.decide')} — ${r.ref_no}`, f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.post(`/api/disputes/${r.id}/decision`, f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  function approve(r, ok) { reasonDlg(t, ok ? t('act.approve') : t('act.reject'), (notes) => api.post(`/api/disputes/${r.id}/approval`, { approve: ok, notes }), load); }
  await load();
  return h('div', {}, h('h1', {}, t('nav.disputes')), h('p', { class: 'muted' }, t('dp.help')), out);
}

export async function visitors({ api, t, can, lang }) {
  const ref = await api.get('/api/ref').catch(() => ({ fuelTypes: [] })); const st = await api.get('/api/stations').catch(() => []);
  const out = h('div', {});
  async function load() { const rows = await api.get('/api/visitors'); out.replaceChildren(table([{ label: t('v.permitNo'), key: 'permit_no' }, { label: t('v.class'), render: (r) => t('v.c.' + r.classification) }, { label: t('f.plate'), render: (r) => h('span', { class: 'ltr' }, r.plate_no) }, { label: t('v.org'), key: 'org_name' }, { label: t('v.maxL'), num: true, render: (r) => num(r.max_liters) }, { label: t('f.to'), render: (r) => dt(r.valid_to) }, { label: t('f.status'), render: (r) => sBadge(r.status) },
    { label: '', render: (r) => r.status === 'pending' && can('visitor.approve') ? h('div', { class: 'row' }, h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(`/api/visitors/${r.id}/decision`, { approve: true }), t('common.saved')); load(); } }, t('act.approve')), h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.post(`/api/visitors/${r.id}/decision`, { approve: false }), t('common.saved')); load(); } }, t('act.reject'))) : '' }], rows)); }
  function add() {
    const f = formEl([{ name: 'classification', label: t('v.class'), type: 'select', options: ['visitor_permit', 'contract_fleet', 'emergency_exception'].map((v) => ({ v, l: t('v.c.' + v) })) }, { name: 'plateNo', label: t('f.plate'), required: true, dir: 'ltr' }, { name: 'orgName', label: t('v.org'), required: true }, { name: 'fuelTypeId', label: t('f.fuel'), type: 'select', options: ref.fuelTypes.map((x) => ({ v: x.id, l: lang === 'ar' ? x.name_ar : x.name_en })) },
      { name: 'originGovernorate', label: t('v.origin') }, { name: 'maxLiters', label: t('v.maxL'), type: 'number', step: '0.01', required: true }, { name: 'validFrom', label: t('f.from'), type: 'datetime-local', value: new Date().toISOString().slice(0, 16), required: true }, { name: 'validTo', label: t('f.to'), type: 'datetime-local', value: new Date(Date.now() + 864e5).toISOString().slice(0, 16), required: true }, { name: 'stationId', label: t('f.station'), type: 'select', optional: true, options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'reason', label: t('f.reason'), type: 'textarea', full: true, required: true }]);
    modal(t('v.add'), f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const v = f.values(); v.validFrom = new Date(v.validFrom).toISOString(); v.validTo = new Date(v.validTo).toISOString(); const x = await guard(() => api.post('/api/visitors', v), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  await load();
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.visitors')), can('visitor.create') ? h('button', { class: 'btn gold', onclick: add }, '+ ', t('v.add')) : null), out);
}

export async function shifts({ api, t, can }) {
  const out = h('div', {});
  const pumps = await api.get('/api/pumps').catch(() => []);
  async function load() { const rows = await api.get('/api/shifts'); out.replaceChildren(table([{ label: t('f.name'), key: 'username' }, { label: t('sh.start'), render: (r) => dt(r.started_at) }, { label: t('sh.end'), render: (r) => r.ended_at ? dt(r.ended_at) : badge(t('sh.open'), 'ok') }, { label: t('sh.handover'), render: (r) => r.handover_confirmed_at ? badge(t('sh.confirmed'), 'ok') : r.handover_to ? badge(t('sh.waiting'), 'warn') : '—' },
    { label: '', render: (r) => r.handover_to && !r.handover_confirmed_at ? h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.post(`/api/shifts/${r.id}/confirm-handover`), t('common.saved')); load(); } }, t('sh.confirm')) : '' }], rows)); }
  const readings = (title, go) => { const f = formEl(pumps.map((p) => ({ name: p.id, label: `${p.pump_no} (${p.fuel_code})`, type: 'number', step: '0.001', value: p.cumulative_reading, dir: 'ltr' }))); f.extra = formEl([{ name: 'notes', label: t('f.notes'), full: true }]); modal(title, h('div', {}, f.el, f.extra.el), [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => go(f.values(), f.extra.values().notes), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]); };
  await load();
  return h('div', {}, h('h1', {}, t('nav.shifts')), h('div', { class: 'row', style: 'margin-bottom:.8rem' }, h('button', { class: 'btn pri', onclick: () => readings(t('sh.openTitle'), (r) => api.post('/api/shifts/open', { readings: r })) }, t('sh.openBtn')), h('button', { class: 'btn', onclick: () => readings(t('sh.closeTitle'), (r, n) => api.post('/api/shifts/close', { readings: r, notes: n })) }, t('sh.closeBtn'))), out);
}
