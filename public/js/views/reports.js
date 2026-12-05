import { h, table, guard, download, toast } from '../lib/ui.js';
import { qstr } from '../lib/api.js';
import { num } from '../lib/i18n.js';

export default async function ({ api, t, can, lang }) {
  const list = await api.get('/api/reports');
  const ref = await api.get('/api/ref').catch(() => ({ governorates: [], fuelTypes: [] }));
  const st = await api.get('/api/stations').catch(() => []);
  const f = { from: new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10), stationId: '', governorateId: '', fuelTypeId: '' };
  let code = list[0]?.code; const out = h('div', {});
  const params = (extra = {}) => qstr({ ...f, lang, ...extra });
  async function run() {
    const r = await guard(() => api.get(`/api/reports/${code}?${params()}`)); if (!r) return;
    const cols = r.columns.map((c) => ({ label: lang === 'ar' ? c.ar : c.en, num: c.num, render: (x) => c.num ? (x[c.key] == null ? '' : num(x[c.key], 3)) : String(x[c.key] ?? '') }));
    const rows = r.rows.concat(Object.keys(r.totals).length ? [{ __tot: true, ...r.totals }] : []);
    out.replaceChildren(h('div', { class: 'row sb', style: 'margin:.6rem 0' }, h('span', { class: 'muted' }, `${r.rows.length} ${t('rp.rows')} · ${r.scopeNote}`),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => open(false) }, '🖨 ', t('rp.print')), h('button', { class: 'btn', onclick: csv }, 'CSV'), can('reports.issue') ? h('button', { class: 'btn gold', onclick: () => open(true) }, t('rp.issue')) : null)),
      table(cols, rows.map((x) => x), { empty: t('common.none') }));
    if (Object.keys(r.totals).length) { const last = out.querySelector('tbody tr:last-child'); if (last) { last.style.fontWeight = '700'; last.querySelectorAll('td').forEach((td, i) => { const c = r.columns[i]; if (c && c.sum) td.textContent = r.totals[c.key]; else if (i === 0) td.textContent = t('rp.total'); else td.textContent = ''; }); } }
  }
  async function open(issue) {
    const html = await guard(() => api.raw('GET', `/api/reports/${code}?${params({ format: 'html', ...(issue ? { issue: 1 } : {}) })}`)); if (!html) return;
    const w = window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank'); if (!w) toast(t('rp.popup'), 'bad');
  }
  async function csv() { const txt = await guard(() => api.raw('GET', `/api/reports/${code}?${params({ format: 'csv' })}`)); if (txt != null) download(`${code}.csv`, txt, 'text/csv;charset=utf-8'); }
  const inp = (k, type = 'date') => h('input', { type, value: f[k], onchange: (e) => { f[k] = e.target.value; } });
  const sel = (k, rows, lbl) => h('select', { onchange: (e) => { f[k] = e.target.value; } }, h('option', { value: '' }, t('common.all')), rows.map((r) => h('option', { value: r.id }, lbl(r))));
  return h('div', {}, h('h1', {}, t('nav.reports')),
    h('div', { class: 'card' }, h('div', { class: 'form' },
      h('div', { class: 'fld full' }, h('label', {}, t('rp.type')), h('select', { onchange: (e) => { code = e.target.value; out.replaceChildren(); } }, list.map((r) => h('option', { value: r.code }, lang === 'ar' ? r.ar : r.en)))),
      h('div', { class: 'fld' }, h('label', {}, t('f.from')), inp('from')), h('div', { class: 'fld' }, h('label', {}, t('f.to')), inp('to')),
      h('div', { class: 'fld' }, h('label', {}, t('f.station')), sel('stationId', st, (s) => s.code)), h('div', { class: 'fld' }, h('label', {}, t('f.gov')), sel('governorateId', ref.governorates, (g) => lang === 'ar' ? g.name_ar : g.name_en)),
      h('div', { class: 'fld' }, h('label', {}, t('f.fuel')), sel('fuelTypeId', ref.fuelTypes, (g) => lang === 'ar' ? g.name_ar : g.name_en))),
      h('button', { class: 'btn pri', onclick: run }, t('common.show'))), out);
}
