import { h, table, sBadge, modal, guard, formEl, badge } from '../lib/ui.js';
import { num, dt } from '../lib/i18n.js';
import { qstr } from '../lib/api.js';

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

/** Profit accounting: management only (permissions profit.*). Selling price comes from the Prices screen; station cost price is proposed/approved here. */
export async function profit({ api, t, can, lang, go }) {
  const [ref, st] = await Promise.all([api.get('/api/ref'), api.get('/api/stations')]);
  const f = { from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), to: today(), stationId: '', fuelTypeId: '' };
  const out = h('div', {});
  const money = (v) => (v == null || v === '' ? '—' : num(v, 3));
  const pct = (v) => (v == null ? '—' : v + '%');
  const sign = (v) => h('span', { class: Number(v) < 0 ? 'bad-t' : '', style: Number(v) < 0 ? 'color:var(--bad)' : '' }, money(v));
  const fuelName = (code) => ref.fuelTypes.find((x) => x.code === code)?.[lang === 'ar' ? 'name_ar' : 'name_en'] || code;
  const cols = (first) => [first, { label: t('pf.liters'), num: true, render: (r) => num(r.liters) }, { label: t('pf.avgSell'), num: true, render: (r) => money(r.avg_sell) }, { label: t('pf.avgCost'), num: true, render: (r) => money(r.avg_cost) },
    { label: t('pf.revenue'), num: true, render: (r) => money(r.revenue) }, { label: t('pf.cost'), num: true, render: (r) => money(r.cost) }, { label: t('pf.profit'), num: true, render: (r) => sign(r.profit) },
    { label: t('pf.margin'), num: true, render: (r) => pct(r.margin_pct) }, { label: t('pf.uncosted'), num: true, render: (r) => Number(r.uncosted_liters) ? h('span', { style: 'color:var(--warn)' }, num(r.uncosted_liters)) : '0' }];
  function costForm(pre = {}) {
    const fm = formEl([{ name: 'stationId', label: t('f.station'), type: 'select', value: pre.stationId || '', options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'fuelTypeId', label: t('f.fuel'), type: 'select', value: pre.fuelTypeId || '', options: ref.fuelTypes.map((x) => ({ v: x.id, l: lang === 'ar' ? x.name_ar : x.name_en })) },
      { name: 'price', label: t('pf.costPrice'), type: 'number', step: '0.001', required: true }, { name: 'effectiveFrom', label: t('f.from'), type: 'datetime-local', value: new Date().toISOString().slice(0, 16) }, { name: 'notes', label: t('f.notes'), optional: true }]);
    modal(t('pf.addCost'), h('div', {}, fm.el, h('p', { class: 'muted' }, t('pf.costNote'))), [saveBtn(() => { const v = fm.values(); v.effectiveFrom = new Date(v.effectiveFrom).toISOString(); return guard(() => api.post('/api/profit/costs', v), t('common.saved')); }, load, t('common.save')), { label: t('common.cancel') }]);
  }
  async function drill(stationId, name) {
    const rows = await guard(() => api.get('/api/profit/transactions?' + qstr({ ...f, stationId })));
    if (rows) modal(`${t('pf.details')} — ${name}`, table([{ label: 'TX', render: (r) => h('span', { class: 'ltr' }, r.tx_no) }, { label: t('f.date'), render: (r) => dt(r.occurred_at) }, { label: t('f.fuel'), key: 'fuel' }, { label: t('pf.liters'), num: true, render: (r) => num(r.liters) }, { label: t('pf.sell'), num: true, render: (r) => money(r.sell_price) }, { label: t('pf.costPrice'), num: true, render: (r) => money(r.cost_price) }, { label: t('pf.profit'), num: true, render: (r) => r.profit == null ? t('pf.uncostedShort') : sign(r.profit) }], rows), [{ label: t('common.close') }]);
  }
  async function load() {
    const [r, costs] = await Promise.all([api.get('/api/profit?' + qstr(f)), api.get('/api/profit/costs')]);
    const s = r.summary;
    const kpi = (v, l, cls = '') => h('div', { class: 'card kpi' }, h('div', { class: 'v ' + cls }, v), h('div', { class: 'l' }, l));
    const pending = costs.filter((c) => c.status === 'pending');
    out.replaceChildren(
      h('div', { class: 'grid g4' }, kpi(money(s.revenue), t('pf.revenue')), kpi(money(s.cost), t('pf.cost')), kpi(money(s.profit), t('pf.profit')), kpi(pct(s.margin_pct), t('pf.margin')), kpi(num(s.liters), t('pf.liters')), kpi(money(s.profit_per_liter), t('pf.perLiter'))),
      Number(s.uncosted_liters) ? h('div', { class: 'card', style: 'border-inline-start:4px solid var(--warn);margin-top:.8rem' }, t('pf.uncostedWarn', { l: num(s.uncosted_liters), v: money(s.uncosted_value) })) : null,
      h('h2', {}, t('pf.current')), h('p', { class: 'muted' }, t('pf.currentHelp')),
      table([{ label: t('f.station'), key: 'station' }, { label: t('f.fuel'), render: (x) => fuelName(x.fuel) }, { label: t('pf.sell'), num: true, render: (x) => money(x.sell_price) }, { label: t('pf.costPrice'), num: true, render: (x) => x.cost_price == null ? h('span', { class: 'muted' }, t('pf.notSet')) : money(x.cost_price) }, { label: t('pf.perLiter'), num: true, render: (x) => x.margin_per_liter == null ? '—' : sign(x.margin_per_liter) },
        { label: '', render: (x) => can('profit.manage') ? h('button', { class: 'btn sm', onclick: () => costForm({ stationId: st.find((y) => y.code === x.station)?.id, fuelTypeId: ref.fuelTypes.find((y) => y.code === x.fuel)?.id }) }, t('pf.setCost')) : '' }], r.current),
      pending.length ? h('h2', {}, t('pf.pending')) : null,
      pending.length ? table([{ label: t('f.station'), key: 'station_code' }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('pf.costPrice'), num: true, render: (x) => money(x.price) }, { label: t('f.from'), render: (x) => dt(x.effective_from) }, { label: t('pf.by'), key: 'created_by_name' },
        { label: '', render: (x) => can('profit.approve') ? h('div', { class: 'row' }, h('button', { class: 'btn sm pri', onclick: async () => { await guard(() => api.post(`/api/profit/costs/${x.id}/decision`, { approve: true }), t('common.saved')); load(); } }, t('act.approve')), h('button', { class: 'btn sm bad', onclick: async () => { await guard(() => api.post(`/api/profit/costs/${x.id}/decision`, { approve: false }), t('common.saved')); load(); } }, t('act.reject'))) : '' }], pending) : null,
      h('h2', {}, t('pf.byStation')), table([...cols({ label: t('f.station'), render: (x) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); drill(x.station_id, x.station); } }, x.station) })], r.byStation),
      h('h2', {}, t('pf.byStationFuel')), table(cols({ label: t('f.station'), render: (x) => x.station + ' · ' + fuelName(x.fuel) }), r.byStationFuel),
      h('h2', {}, t('pf.byFuel')), table(cols({ label: t('f.fuel'), render: (x) => fuelName(x.fuel) }), r.byFuel),
      h('h2', {}, t('pf.byMonth')), table(cols({ label: t('pf.month'), key: 'month' }), r.byMonth),
      h('p', { class: 'muted', style: 'margin-top:1rem' }, t('pf.note')),
      h('details', { class: 'card' }, h('summary', {}, t('pf.costHistory')), table([{ label: t('f.station'), key: 'station_code' }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('pf.costPrice'), num: true, render: (x) => money(x.price) }, { label: t('f.from'), render: (x) => dt(x.effective_from) }, { label: t('f.to'), render: (x) => x.effective_to ? dt(x.effective_to) : '—' }, { label: t('f.status'), render: (x) => sBadge(x.status) }, { label: t('pf.by'), render: (x) => x.created_by_name + (x.approved_by_name ? ' → ' + x.approved_by_name : '') }], costs)));
  }
  const filt = h('div', { class: 'card row' },
    h('div', {}, h('label', {}, t('f.from')), h('input', { type: 'date', value: f.from, onchange: (e) => { f.from = e.target.value; load(); } })), h('div', {}, h('label', {}, t('f.to')), h('input', { type: 'date', value: f.to, onchange: (e) => { f.to = e.target.value; load(); } })),
    h('div', {}, h('label', {}, t('f.station')), h('select', { onchange: (e) => { f.stationId = e.target.value; load(); } }, h('option', { value: '' }, t('common.all')), ...st.map((s) => h('option', { value: s.id }, s.code)))),
    h('div', {}, h('label', {}, t('f.fuel')), h('select', { onchange: (e) => { f.fuelTypeId = e.target.value; load(); } }, h('option', { value: '' }, t('common.all')), ...ref.fuelTypes.map((x) => h('option', { value: x.id }, lang === 'ar' ? x.name_ar : x.name_en)))));
  const exp = (format) => async () => { const body = await guard(() => api.raw('GET', '/api/profit?' + qstr({ ...f, lang, format }))); if (!body) return; const type = format === 'csv' ? 'text/csv' : 'text/html'; const url = URL.createObjectURL(new Blob([body], { type })); if (format === 'csv') { const a = h('a', { href: url, download: 'profit.csv' }); document.body.append(a); a.click(); a.remove(); } else window.open(url, '_blank'); };
  await load();
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.profit')), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => go('prices') }, t('pf.sellPrices')), h('button', { class: 'btn', onclick: exp('csv') }, 'CSV'), h('button', { class: 'btn', onclick: exp('html') }, t('common.print')), can('profit.manage') ? h('button', { class: 'btn gold', onclick: () => costForm() }, '+ ', t('pf.addCost')) : null)),
    h('p', { class: 'muted' }, t('pf.intro')), filt, out);
}
