import { h, table, sBadge, modal, guard, formEl, badge, openAttachment } from '../lib/ui.js';
import { num, dt } from '../lib/i18n.js';

export default async function ({ api, t, can }) {
  const out = h('div', {});
  const f = { status: '', q: '' };
  async function load() {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    const rows = await api.get('/api/fuel/transactions?' + q);
    out.replaceChildren(table([
      { label: t('f.txno'), render: (r) => h('a', { href: '#', class: 'ltr', onclick: (e) => { e.preventDefault(); detail(r.id); } }, r.tx_no) }, { label: t('f.date'), render: (r) => dt(r.occurred_at) },
      { label: t('f.plate'), render: (r) => h('span', { class: 'ltr' }, r.plate_no) }, { label: t('f.driver'), key: 'driver' }, { label: t('f.station'), key: 'station' }, { label: t('f.fuel'), key: 'fuel' },
      { label: t('st.actual'), num: true, render: (r) => num(r.liters) }, { label: t('f.price'), num: true, render: (r) => num(r.unit_price) }, { label: t('f.value'), num: true, render: (r) => num(r.value, 0) },
      { label: t('f.source'), render: (r) => r.source === 'offline' ? badge(t('st.offline'), 'info') : t('st.online') }, { label: t('f.status'), render: (r) => sBadge(r.status) }], rows));
  }
  async function detail(id) {
    const d = await guard(() => api.get('/api/fuel/transactions/' + id)); if (!d) return;
    const x = d.transaction;
    const actions = [];
    if (can('tx.correct.request') && x.status === 'approved') actions.push({ label: t('tx.requestCorrection'), cls: 'pri', run: () => correction(x) });
    if (can('disputes.create') && x.status === 'approved') actions.push({ label: t('act.dispute'), run: () => dispute(x) });
    if (can('exceptions.approve') && x.status === 'pending_review') actions.push({ label: t('tx.approveException'), cls: 'gold', run: () => exception(x) });
    modal(`${x.tx_no} — ${x.plate_no}`, h('div', {}, h('div', { class: 'grid g2' }, [[t('f.status'), sBadge(x.status)], [t('f.driver'), x.driver_name], [t('f.station'), `${x.station_code}`], [t('f.fuel'), x.fuel_code], [t('st.actual'), num(x.liters)], [t('f.price'), num(x.unit_price)], [t('f.value'), num(x.value, 0)],
      [t('st.before'), num(x.pump_before)], [t('st.after'), num(x.pump_after)], [t('st.meterDiff'), num(x.pump_diff_liters)], [t('st.odometer'), num(x.odometer_km, 1)], [t('f.date'), dt(x.occurred_at)]].map(([l, v]) => h('div', {}, h('div', { class: 'muted' }, l), h('b', {}, v)))),
      h('h3', {}, t('tx.evidence')), table([{ label: t('f.kind'), key: 'kind' }, { label: 'SHA-256', render: (r) => h('code', { class: 'ltr', style: 'font-size:.7rem;word-break:break-all' }, r.sha256) }, { label: '', render: (r) => r.attachment_id ? h('button', { class: 'btn sm', onclick: () => openAttachment(r.attachment_id) }, t('tx.open')) : '' }], d.evidence),
      d.alerts.length ? [h('h3', {}, t('nav.alerts')), table([{ label: t('f.rule'), key: 'rule_code' }, { label: t('f.severity'), render: (r) => sBadge(r.severity) }, { label: t('f.status'), render: (r) => sBadge(r.status) }], d.alerts)] : null,
      h('h3', {}, t('tx.ledger')), table([{ label: '#', key: 'seq' }, { label: t('f.kind'), key: 'entry_type' }, { label: t('st.actual'), num: true, render: (r) => num(r.liters) }, { label: t('f.value'), num: true, render: (r) => num(r.value, 0) }], d.ledger)), [...actions, { label: t('common.close') }]);
  }
  function correction(x) {
    const f = formEl([{ name: 'kind', label: t('f.kind'), type: 'select', options: [{ v: 'reversal', l: t('tx.reversal') }, { v: 'correction', l: t('tx.correction') }] }, { name: 'newLiters', label: t('tx.newLiters'), type: 'number', step: '0.001' }, { name: 'newUnitPrice', label: t('tx.newPrice'), type: 'number', step: '0.001' }, { name: 'reason', label: t('f.reason'), type: 'textarea', full: true, required: true }]);
    modal(t('tx.requestCorrection'), f.el, [{ label: t('common.send'), cls: 'pri', run: async () => (await guard(() => api.post(`/api/fuel/${x.id}/correction`, f.values()), t('common.saved'))) ? true : false }, { label: t('common.cancel') }]);
  }
  function dispute(x) {
    const f = formEl([{ name: 'reason', label: t('f.reason'), type: 'textarea', full: true, required: true }]);
    modal(t('act.dispute'), f.el, [{ label: t('common.send'), cls: 'pri', run: async () => (await guard(() => api.post('/api/disputes', { txId: x.id, ...f.values() }), t('common.saved'))) ? true : false }, { label: t('common.cancel') }]);
  }
  function exception(x) {
    const f = formEl([{ name: 'reason', label: t('f.reason'), type: 'textarea', full: true, required: true }]);
    modal(t('tx.approveException'), f.el, [{ label: t('tx.approveException'), cls: 'gold', run: async () => { const r = await guard(() => api.post(`/api/fuel/${x.id}/exception`, f.values()), t('common.saved')); if (r) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  const status = h('select', { onchange: (e) => { f.status = e.target.value; load(); } }, [['', t('common.all')], ['approved', t('st.approved')], ['pending_review', t('st.pending_review')], ['pending_otp', t('st.pending_otp')], ['pending_confirmation', t('st.pending_confirmation')], ['rejected', t('st.rejected')], ['reversed', t('st.reversed')]].map(([v, l]) => h('option', { value: v }, l)));
  const q = h('input', { placeholder: t('f.plate'), dir: 'ltr', oninput: (e) => { clearTimeout(q._t); q._t = setTimeout(() => { f.q = e.target.value; load(); }, 300); } });
  await load();
  return h('div', {}, h('h1', {}, t('nav.transactions')), h('div', { class: 'row', style: 'margin-bottom:.8rem' }, status, h('div', { style: 'max-width:220px' }, q)), out);
}
