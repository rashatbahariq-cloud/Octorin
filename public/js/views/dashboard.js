import { h, table, sBadge } from '../lib/ui.js';
import { num } from '../lib/i18n.js';
import { qstr } from '../lib/api.js';

function bars(rows, label, val) {
  const max = Math.max(1, ...rows.map((r) => Number(val(r))));
  return h('div', { class: 'bars' }, rows.map((r) => h('div', { class: 'bar' }, h('span', {}, label(r)), h('i', { style: `width:${Math.max(2, (Number(val(r)) / max) * 100)}%` }), h('span', {}, num(val(r), 0)))));
}
function spark(daily, t) {
  const days = [...new Set(daily.map((d) => d.day))];
  if (!days.length) return h('div', { class: 'muted' }, t('common.none'));
  const byDay = days.map((d) => daily.filter((x) => x.day === d).reduce((a, x) => a + Number(x.liters), 0));
  const max = Math.max(1, ...byDay), W = 560, H = 140, bw = W / days.length;
  const svg = `<svg viewBox="0 0 ${W} ${H + 22}" width="100%" role="img" aria-label="${t('dash.daily')}">${byDay.map((v, i) => `<rect x="${i * bw + 3}" y="${H - (v / max) * H}" width="${bw - 6}" height="${(v / max) * H}" rx="3" fill="var(--gold)"><title>${days[i]}: ${num(v)}</title></rect>`).join('')}${days.map((d, i) => (days.length <= 16 || i % 3 === 0) ? `<text x="${i * bw + bw / 2}" y="${H + 15}" font-size="10" text-anchor="middle" fill="var(--muted)">${d.slice(5)}</text>` : '').join('')}</svg>`;
  return h('div', { html: svg });
}

export default async function ({ api, t, lang }) {
  const gov = await api.get('/api/ref').catch(() => null);
  const f = { from: '', to: '', governorateId: '', fuelTypeId: '' };
  const out = h('div', {});
  const load = async () => {
    const d = await api.get('/api/dashboard?' + qstr(f));
    const K = d.kpi;
    out.replaceChildren(
      h('div', { class: 'grid g4' }, [[t('dash.liters'), num(K.liters)], [t('dash.value'), num(K.value, 0)], [t('dash.ops'), num(K.ops, 0)], [t('dash.vehicles'), num(K.vehicles, 0)], [t('dash.offlineOps'), num(K.offline_ops, 0)]].map(([l, v]) => h('div', { class: 'card kpi' }, h('span', { class: 'v' }, v), h('span', { class: 'l' }, l)))),
      d.pending ? h('div', { class: 'card', style: 'margin-top:.9rem' }, h('h3', {}, t('dash.pending')), h('div', { class: 'row' }, Object.entries(d.pending).filter(([, n]) => Number(n) > 0).map(([k, n]) => h('a', { class: 'badge warn', href: '#/approvals' }, `${t('pend.' + k)}: ${n}`)), Object.values(d.pending).every((n) => Number(n) === 0) ? h('span', { class: 'muted' }, t('common.none')) : null)) : null,
      d.alerts.length ? h('div', { class: 'card', style: 'margin-top:.9rem' }, h('h3', {}, t('dash.alerts')), h('div', { class: 'row' }, d.alerts.map((a) => h('a', { href: '#/alerts' }, sBadge(a.severity), ` ${a.n}`)))) : null,
      h('div', { class: 'grid g2', style: 'margin-top:.9rem' },
        h('div', { class: 'card' }, h('h3', {}, t('dash.daily')), spark(d.daily, t)),
        h('div', { class: 'card' }, h('h3', {}, t('dash.byGov')), bars(d.byGovernorate, (r) => lang === 'ar' ? r.name_ar : r.name_en, (r) => r.liters))),
      h('div', { class: 'grid g2', style: 'margin-top:.9rem' },
        h('div', { class: 'card' }, h('h3', {}, t('dash.byStation')), bars(d.byStation, (r) => r.code, (r) => r.liters)),
        h('div', { class: 'card' }, h('h3', {}, t('dash.byFuel')), bars(d.byFuel, (r) => lang === 'ar' ? r.name_ar : r.name_en, (r) => r.liters))),
      h('h3', { style: 'margin-top:1rem' }, t('dash.wallets')),
      table([{ label: t('f.station'), key: 'station' }, { label: t('f.fuel'), key: 'fuel' }, { label: t('w.status'), render: (r) => sBadge(r.contract_status) }, { label: t('w.fin'), num: true, render: (r) => num(r.financial_balance, 0) },
        { label: t('w.lit'), num: true, render: (r) => num(r.liter_balance) }, { label: t('w.reserved'), num: true, render: (r) => num(r.reserved_liters) }, { label: t('w.dues'), num: true, render: (r) => num(r.station_dues, 0) },
        { label: t('w.paid'), num: true, render: (r) => num(r.paid_amount, 0) }, { label: t('w.under'), num: true, render: (r) => num(r.under_reconciliation_amount, 0) }], d.wallets),
      h('h3', { style: 'margin-top:1rem' }, t('dash.top')), table([{ label: t('f.plate'), key: 'plate_no' }, { label: t('dash.liters'), num: true, render: (r) => num(r.liters) }], d.topVehicles));
  };
  const date = (k) => h('input', { type: 'date', onchange: (e) => { f[k] = e.target.value; load(); } });
  const sel = (k, opts) => h('select', { onchange: (e) => { f[k] = e.target.value; load(); } }, h('option', { value: '' }, t('common.all')), opts.map((o) => h('option', { value: o.id }, lang === 'ar' ? o.name_ar : o.name_en)));
  await load();
  return h('div', {}, h('h1', {}, t('nav.dashboard')),
    h('div', { class: 'row card', style: 'margin-bottom:.9rem' }, h('div', {}, h('label', {}, t('f.from')), date('from')), h('div', {}, h('label', {}, t('f.to')), date('to')),
      gov ? [h('div', {}, h('label', {}, t('f.gov')), sel('governorateId', gov.governorates)), h('div', {}, h('label', {}, t('f.fuel')), sel('fuelTypeId', gov.fuelTypes))] : null), out);
}
