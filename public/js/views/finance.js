import { h, table, sBadge, modal, guard, formEl, badge } from '../lib/ui.js';
import { num, dt } from '../lib/i18n.js';

const opts = (rows, lang) => rows.map((r) => ({ v: r.id, l: lang === 'ar' ? r.name_ar : r.name_en }));
const saveBtn = (fn, after, label) => ({ label, cls: 'pri', run: async () => { const x = await fn(); if (x) { after?.(); return true; } return false; } });
const today = () => new Date().toISOString().slice(0, 10);

export async function prices({ api, t, can, lang }) {
  const [ref, st] = await Promise.all([api.get('/api/ref'), api.get('/api/stations')]);
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/prices');
    out.replaceChildren(table([{ label: t('f.fuel'), key: 'fuel_code' }, { label: t('f.station'), render: (r) => r.station_code || t('p.all') }, { label: t('f.price'), num: true, render: (r) => num(r.price) }, { label: t('f.from'), render: (r) => dt(r.effective_from) }, { label: t('f.to'), render: (r) => r.effective_to ? dt(r.effective_to) : '—' },
      { label: t('f.status'), render: (r) => sBadge(r.status) }, { label: '', render: (r) => r.status === 'pending' && can('prices.approve') ? h('div', { class: 'row' }, h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(`/api/prices/${r.id}/decision`, { approve: true }), t('common.saved')); load(); } }, t('act.approve')), h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.post(`/api/prices/${r.id}/decision`, { approve: false }), t('common.saved')); load(); } }, t('act.reject'))) : '' }], rows));
  }
  function add() {
    const f = formEl([{ name: 'fuelTypeId', label: t('f.fuel'), type: 'select', options: opts(ref.fuelTypes, lang) }, { name: 'stationId', label: t('f.station'), type: 'select', optional: true, options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'price', label: t('f.price'), type: 'number', step: '0.001', required: true }, { name: 'effectiveFrom', label: t('f.from'), type: 'datetime-local', required: true, value: new Date().toISOString().slice(0, 16) }, { name: 'notes', label: t('f.notes'), type: 'textarea', full: true }]);
    modal(t('p.propose'), h('div', {}, f.el, h('p', { class: 'muted' }, t('p.note'))), [saveBtn(() => { const v = f.values(); v.effectiveFrom = new Date(v.effectiveFrom).toISOString(); return guard(() => api.post('/api/prices', v), t('common.saved')); }, load, t('common.save')), { label: t('common.cancel') }]);
  }
  await load();
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.prices')), can('prices.create') ? h('button', { class: 'btn gold', onclick: add }, '+ ', t('p.propose')) : null), out);
}

export async function wallets({ api, t, can, lang }) {
  const ref = await api.get('/api/ref');
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/wallets');
    out.replaceChildren(table([{ label: t('f.station'), key: 'station_code' }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('w.model'), render: (r) => r.contract_model ? t('w.m.' + r.contract_model) : '—' }, { label: t('w.status'), render: (r) => sBadge(r.contract_status) },
      { label: t('w.fin'), num: true, render: (r) => num(r.financial_balance, 0) }, { label: t('w.lit'), num: true, render: (r) => num(r.liter_balance) }, { label: t('w.reserved'), num: true, render: (r) => num(r.reserved_liters) }, { label: t('w.dues'), num: true, render: (r) => num(r.station_dues, 0) }, { label: t('w.paid'), num: true, render: (r) => num(r.paid_amount, 0) },
      { label: '', render: (r) => h('div', { class: 'row' }, can('contract.request') ? h('button', { class: 'btn sm', onclick: () => request(r) }, t('w.setModel')) : null, r.contract_status === 'pending_approval' && can('contract.approve') ? [h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(`/api/wallets/${r.id}/contract-decision`, { approve: true }), t('common.saved')); load(); } }, t('act.approve')), h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.post(`/api/wallets/${r.id}/contract-decision`, { approve: false }), t('common.saved')); load(); } }, t('act.reject'))] : null) }], rows));
  }
  function request(w) {
    const f = formEl([{ name: 'model', label: t('w.model'), type: 'select', options: [{ v: 'amount', l: t('w.m.amount') }, { v: 'fixed_quantity', l: t('w.m.fixed_quantity') }] }]);
    modal(`${t('w.setModel')} — ${w.station_code} / ${w.fuel_code}`, h('div', {}, f.el, h('p', { class: 'muted' }, t('w.modelNote'))), [saveBtn(() => guard(() => api.post('/api/wallets/contract', { stationId: w.station_id, fuelTypeId: w.fuel_type_id, ...f.values() }), t('common.saved')), load, t('w.requestApproval')), { label: t('common.cancel') }]);
  }
  await load();
  return h('div', {}, h('h1', {}, t('nav.wallets')), h('p', { class: 'muted' }, t('w.help')), out);
}

export async function funding({ api, t, can, lang }) {
  const [ref, st] = await Promise.all([api.get('/api/ref'), api.get('/api/stations')]);
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/funding');
    out.replaceChildren(table([{ label: t('f.doc'), key: 'doc_no' }, { label: t('f.date'), key: 'funded_at', render: (r) => String(r.funded_at).slice(0, 10) }, { label: t('fu.funder'), key: 'funder' }, { label: t('f.station'), key: 'station_code' }, { label: t('f.fuel'), key: 'fuel_code' },
      { label: t('fu.amount'), num: true, render: (r) => num(r.amount, 0) }, { label: t('fu.liters'), num: true, render: (r) => r.liters ? num(r.liters) : '—' }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: '', render: (r) => r.status === 'pending' && can('funding.approve') ? h('div', { class: 'row' }, h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(`/api/funding/${r.id}/decision`, { approve: true }), t('common.saved')); load(); } }, t('act.approve')), h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.post(`/api/funding/${r.id}/decision`, { approve: false }), t('common.saved')); load(); } }, t('act.reject'))) : '' }], rows));
  }
  function add() {
    const f = formEl([{ name: 'funder', label: t('fu.funder'), required: true }, { name: 'stationId', label: t('f.station'), type: 'select', options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'fuelTypeId', label: t('f.fuel'), type: 'select', options: opts(ref.fuelTypes, lang) }, { name: 'amount', label: t('fu.amount'), type: 'number', step: '0.001' }, { name: 'liters', label: t('fu.liters'), type: 'number', step: '0.001' }, { name: 'referencePrice', label: t('fu.refPrice'), type: 'number', step: '0.001' }, { name: 'fundedAt', label: t('f.date'), type: 'date', value: today(), required: true }, { name: 'docNo', label: t('f.doc'), dir: 'ltr' }]);
    modal(t('fu.add'), h('div', {}, f.el, h('p', { class: 'muted' }, t('fu.note'))), [saveBtn(() => guard(() => api.post('/api/funding', f.values()), t('common.saved')), load, t('common.save')), { label: t('common.cancel') }]);
  }
  await load();
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.funding')), can('funding.create') ? h('button', { class: 'btn gold', onclick: add }, '+ ', t('fu.add')) : null), out);
}

export async function accounting({ api, t, can, lang }) {
  const [ref, st] = await Promise.all([api.get('/api/ref'), api.get('/api/stations')]);
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/reconciliations');
    out.replaceChildren(table([{ label: t('f.station'), key: 'station_code' }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('f.period'), render: (r) => `${String(r.period_start).slice(0, 10)} → ${String(r.period_end).slice(0, 10)}` }, { label: t('r.sys'), num: true, render: (r) => num(r.system_liters) }, { label: t('r.pump'), num: true, render: (r) => num(r.pump_liters) },
      { label: t('r.inv'), num: true, render: (r) => r.invoiced_liters == null ? '—' : num(r.invoiced_liters) }, { label: t('r.dpump'), num: true, render: (r) => num(r.diff_liters_pump) }, { label: t('r.dinv'), num: true, render: (r) => r.diff_liters_invoice == null ? '—' : num(r.diff_liters_invoice) }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: '', render: (r) => r.status !== 'approved' && can('finance.approve') ? h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(`/api/reconciliations/${r.id}/approve`), t('common.saved')); load(); } }, t('act.approve')) : '' }], rows));
  }
  const base = () => [{ name: 'stationId', label: t('f.station'), type: 'select', options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'fuelTypeId', label: t('f.fuel'), type: 'select', options: opts(ref.fuelTypes, lang) }];
  const dlg = (title, extra, url) => { const f = formEl([...base(), ...extra]); modal(title, f.el, [saveBtn(() => guard(() => api.post(url, f.values()), t('common.saved')), load, t('common.save')), { label: t('common.cancel') }]); };
  await load();
  return h('div', {}, h('h1', {}, t('nav.accounting')), can('finance.manage') ? h('div', { class: 'row', style: 'margin-bottom:.8rem' },
    h('button', { class: 'btn', onclick: () => dlg(t('r.addInvoice'), [{ name: 'invoiceNo', label: t('r.invoiceNo'), required: true, dir: 'ltr' }, { name: 'liters', label: t('fu.liters'), type: 'number', step: '0.001', required: true }, { name: 'amount', label: t('fu.amount'), type: 'number', step: '0.001', required: true }, { name: 'description', label: t('f.notes') }], '/api/invoices') }, '+ ', t('r.addInvoice')),
    h('button', { class: 'btn', onclick: () => dlg(t('r.addPayment'), [{ name: 'amount', label: t('fu.amount'), type: 'number', step: '0.001', required: true }, { name: 'reference', label: t('r.payRef'), required: true }], '/api/payments') }, '+ ', t('r.addPayment')),
    h('button', { class: 'btn gold', onclick: () => dlg(t('r.new'), [{ name: 'periodStart', label: t('f.from'), type: 'date', required: true }, { name: 'periodEnd', label: t('f.to'), type: 'date', required: true, value: today() }, { name: 'invoicedLiters', label: t('r.inv'), type: 'number', step: '0.001' }, { name: 'invoicedValue', label: t('r.invVal'), type: 'number', step: '0.001' }, { name: 'notes', label: t('f.notes') }], '/api/reconciliations') }, '+ ', t('r.new'))) : null,
    h('p', { class: 'muted' }, t('r.help')), out);
}

export async function cycles({ api, t, can, lang }) {
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/cycles');
    out.replaceChildren(table([{ label: '#', key: 'cycle_no' }, { label: t('f.from'), render: (r) => String(r.start_date).slice(0, 10) }, { label: t('f.to'), render: (r) => r.end_date ? String(r.end_date).slice(0, 10) : '—' }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: '', render: (r) => h('div', { class: 'row' }, r.status === 'open' && can('cycles.manage') ? h('button', { class: 'btn sm gold', onclick: async () => { if (confirm(t('c.beginConfirm'))) { await guard(() => api.post(`/api/cycles/${r.id}/begin-closure`), t('common.saved')); load(); } } }, t('c.begin')) : null, r.status !== 'open' ? h('button', { class: 'btn sm', onclick: () => closures(r) }, t('c.closures')) : null) }], rows));
  }
  async function closures(c) {
    const rows = await api.get(`/api/cycles/${c.id}/closures`);
    const body = h('div', {}, table([{ label: t('f.station'), key: 'station_code' }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('c.funded'), num: true, render: (r) => num(r.funded_amount, 0) }, { label: t('c.dispL'), num: true, render: (r) => num(r.dispensed_liters) }, { label: t('c.dispV'), num: true, render: (r) => num(r.dispensed_value, 0) }, { label: t('c.remL'), num: true, render: (r) => num(r.remaining_liters) }, { label: t('c.remA'), num: true, render: (r) => num(r.remaining_amount, 0) },
      { label: t('c.disp'), render: (r) => r.disposition ? t('c.d.' + r.disposition) : badge(t('c.undecided'), 'warn') }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: '', render: (r) => h('div', { class: 'row' }, r.status === 'pending' && can('cycles.manage') ? h('button', { class: 'btn sm', onclick: () => disp(r, c) }, t('c.setDisp')) : null, r.status === 'pending' && r.disposition && can('cycles.approve') ? h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(`/api/closures/${r.id}/approve`), t('common.saved')); closures(c); } }, t('act.approve')) : null) }], rows),
      can('cycles.approve') && c.status === 'closing' ? h('div', { style: 'margin-top:1rem' }, h('button', { class: 'btn gold', onclick: async () => { const x = await guard(() => api.post(`/api/cycles/${c.id}/close`), t('c.closed')); if (x) { document.querySelector('.modal')?.remove(); load(); } } }, t('c.close'))) : null);
    modal(`${t('c.closures')} #${c.cycle_no}`, body, [{ label: t('common.close') }]);
  }
  function disp(r, c) {
    const f = formEl([{ name: 'disposition', label: t('c.disp'), type: 'select', options: ['carry_forward', 'refund', 'settle', 'other'].map((v) => ({ v, l: t('c.d.' + v) })) }, { name: 'notes', label: t('f.notes'), type: 'textarea', full: true, required: true }]);
    modal(t('c.setDisp'), h('div', {}, h('p', { class: 'muted' }, t('c.noAuto')), f.el), [saveBtn(() => guard(() => api.post(`/api/closures/${r.id}/disposition`, f.values()), t('common.saved')), () => closures(c), t('common.save')), { label: t('common.cancel') }]);
  }
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.cycles')), can('cycles.manage') ? h('button', { class: 'btn gold', onclick: async () => { await guard(() => api.post('/api/cycles', {}), t('common.saved')); load(); } }, '+ ', t('c.open')) : null), h('p', { class: 'muted' }, t('c.help')), await (async () => { await load(); return out; })());
}

export async function clearing({ api, t, can, lang }) {
  const out = h('div', {}); const f = formEl([{ name: 'from', label: t('f.from'), type: 'date', value: today().slice(0, 8) + '01' }, { name: 'to', label: t('f.to'), type: 'date', value: today() }]);
  async function load() {
    const v = f.values(); const rows = await guard(() => api.get(`/api/clearing?from=${v.from}&to=${v.to}`)); if (!rows) return;
    out.replaceChildren(table([{ label: t('cl.debtor'), render: (r) => lang === 'ar' ? r.debtor_ar : r.debtor_en }, { label: t('cl.creditor'), render: (r) => lang === 'ar' ? r.creditor_ar : r.creditor_en }, { label: t('f.fuel'), render: (r) => lang === 'ar' ? r.fuel_ar : r.fuel_en }, { label: t('fu.liters'), num: true, render: (r) => num(r.liters) }, { label: t('fu.amount'), num: true, render: (r) => num(r.amount, 0) }, { label: t('cl.entries'), num: true, key: 'entries' }], rows),
      rows.length ? h('button', { class: 'btn gold', style: 'margin-top:.8rem', onclick: async () => { await guard(() => api.post('/api/clearing/settlements', v), t('common.saved')); } }, t('cl.create')) : null);
  }
  await load();
  return h('div', {}, h('h1', {}, t('nav.clearing')), h('p', { class: 'muted' }, t('cl.help')), h('div', { class: 'row card', style: 'margin-bottom:.8rem' }, f.el, h('button', { class: 'btn pri', onclick: load }, t('common.show'))), out);
}
