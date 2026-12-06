import { h, table, sBadge, modal, guard, formEl, badge } from '../lib/ui.js';
import { num, dt } from '../lib/i18n.js';

const opts = (rows, lang, v = 'id') => rows.map((r) => ({ v: r[v], l: lang === 'ar' ? r.name_ar : r.name_en }));

export async function vehicles({ api, t, can, lang }) {
  const ref = await api.get('/api/ref');
  const out = h('div', {}); let q = '';
  async function load() {
    const rows = await api.get('/api/vehicles' + (q ? '?q=' + encodeURIComponent(q) : ''));
    out.replaceChildren(table([{ label: t('f.plate'), render: (r) => h('b', { class: 'ltr' }, r.plate_no) }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('f.type'), key: 'vehicle_type' }, { label: t('v.tank'), num: true, render: (r) => num(r.tank_capacity_liters) },
      { label: t('v.perFill'), num: true, render: (r) => num(r.per_fill_limit_liters) }, { label: t('v.daily'), num: true, render: (r) => num(r.daily_limit_liters) }, { label: t('v.monthly'), num: true, render: (r) => num(r.monthly_limit_liters) },
      { label: t('f.status'), render: (r) => [sBadge(r.status), r.is_demo ? badge('DEMO', 'warn') : null, r.is_visitor ? badge(t('f.visitor'), 'info') : null] },
      { label: '', render: (r) => h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => qr(r) }, 'QR'), can('master.write') ? h('button', { class: 'btn sm', onclick: () => edit(r) }, t('common.edit')) : null) }], rows));
  }
  async function qr(r) {
    const d = await guard(() => api.get(`/api/vehicles/${r.id}/qr`)); if (!d) return;
    modal(`QR — ${d.plate}`, h('div', { class: 'qrbox', style: 'text-align:center' }, h('div', { html: d.svg }), h('div', { class: 'ltr', style: 'font-size:1.4rem;font-weight:700' }, d.plate), h('div', { class: 'ltr muted', style: 'font-size:.7rem;word-break:break-all' }, d.manualCode), h('p', { class: 'muted' }, t('v.qrNote'))), [{ label: t('common.print'), cls: 'pri', run: () => { window.print(); return false; } }, { label: t('common.close') }]);
  }
  function edit(r) {
    const f = formEl([{ name: 'tankCapacityLiters', label: t('v.tank'), type: 'number', value: r.tank_capacity_liters, step: '0.01' }, { name: 'perFillLimitLiters', label: t('v.perFill'), type: 'number', value: r.per_fill_limit_liters, step: '0.01' },
      { name: 'dailyLimitLiters', label: t('v.daily'), type: 'number', value: r.daily_limit_liters, step: '0.01' }, { name: 'monthlyLimitLiters', label: t('v.monthly'), type: 'number', value: r.monthly_limit_liters, step: '0.01' },
      { name: 'status', label: t('f.status'), type: 'select', options: ['active', 'suspended', 'inactive'].map((v) => ({ v, l: t('st.' + v) })), value: r.status }]);
    modal(`${t('common.edit')} — ${r.plate_no}`, f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.put('/api/vehicles/' + r.id, f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  function add() {
    const f = formEl([{ name: 'plateNo', label: t('f.plate'), required: true, dir: 'ltr' }, { name: 'vin', label: 'VIN', dir: 'ltr' }, { name: 'fuelTypeId', label: t('f.fuel'), type: 'select', options: opts(ref.fuelTypes, lang) },
      { name: 'homeGovernorateId', label: t('f.gov'), type: 'select', optional: true, options: opts(ref.governorates, lang) }, { name: 'vehicleType', label: t('f.type') }, { name: 'make', label: t('v.make') }, { name: 'model', label: t('v.model') }, { name: 'year', label: t('v.year'), type: 'number' },
      { name: 'costCenter', label: t('v.costCenter') }, { name: 'orgUnit', label: t('v.orgUnit') }, { name: 'tankCapacityLiters', label: t('v.tank'), type: 'number', step: '0.01' }, { name: 'perFillLimitLiters', label: t('v.perFill'), type: 'number', step: '0.01' },
      { name: 'dailyLimitLiters', label: t('v.daily'), type: 'number', step: '0.01' }, { name: 'monthlyLimitLiters', label: t('v.monthly'), type: 'number', step: '0.01' }, { name: 'currentOdometer', label: t('v.odometer'), type: 'number', step: '0.1' }]);
    modal(t('v.add'), f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.post('/api/vehicles', f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  await load();
  const importCsv = () => csvImporter({ api, t, title: 'imp.title', endpoint: '/api/vehicles/import', file: 'vehicles', cols: ['plate', 'vin', 'fuel', 'governorate', 'type', 'tank', 'perFill', 'daily', 'monthly', 'costCenter'], example: 'ABC-1234,,DIESEL,KRB,truck,200,150,300,3000,CC-01', keyLabel: 'f.plate', onDone: load });
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.vehicles')), can('master.write') ? h('div', { class: 'row' }, h('button', { class: 'btn', onclick: importCsv }, t('imp.title')), h('button', { class: 'btn gold', onclick: add }, '+ ', t('v.add'))) : null),
    h('div', { style: 'max-width:260px;margin-bottom:.8rem' }, h('input', { placeholder: t('f.plate'), dir: 'ltr', oninput: (e) => { clearTimeout(e.target._t); e.target._t = setTimeout(() => { q = e.target.value; load(); }, 300); } })), out);
}

export async function drivers({ api, t, can, lang }) {
  const [ref, veh] = await Promise.all([api.get('/api/ref'), api.get('/api/vehicles')]);
  const out = h('div', {});
  async function load() {
    const rows = await api.get('/api/drivers');
    out.replaceChildren(table([{ label: t('f.name'), render: (r) => [r.full_name, r.is_demo ? badge('DEMO', 'warn') : null] }, { label: t('login.user'), render: (r) => h('span', { class: 'ltr' }, r.username) }, { label: t('f.phone'), render: (r) => h('span', { class: 'ltr' }, r.phone) }, { label: t('f.status'), render: (r) => sBadge(r.status) },
      { label: '', render: (r) => can('master.write') ? h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => authz(r) }, t('d.authorize')), h('button', { class: 'btn sm', onclick: () => editDriver(r) }, t('common.edit')), h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.put(`/api/drivers/${r.id}/status`, { status: r.status === 'active' ? 'suspended' : 'active' }), t('common.saved')); load(); } }, r.status === 'active' ? t('d.suspend') : t('d.activate'))) : '' }], rows));
  }
  function editDriver(d) {
    const f = formEl([{ name: 'fullName', label: t('f.name'), value: d.full_name, required: true }, { name: 'phone', label: t('f.phone'), value: d.phone, dir: 'ltr' }, { name: 'employeeNo', label: t('f.empNo'), value: d.employee_no || '', optional: true, dir: 'ltr' }, { name: 'orgUnit', label: t('f.orgUnit'), value: d.org_unit || '', optional: true },
      { name: 'governorateId', label: t('f.gov'), type: 'select', optional: true, value: d.governorate_id || '', options: ref.governorates.map((g) => ({ v: g.id, l: lang === 'ar' ? g.name_ar : g.name_en })) }]);
    modal(`${t('common.edit')} — ${d.full_name}`, f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const v = f.values(); const x = await guard(() => api.put(`/api/drivers/${d.id}`, { fullName: v.fullName, phone: v.phone, employeeNo: v.employeeNo || null, orgUnit: v.orgUnit || null, governorateId: v.governorateId || null }), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  function authz(d) {
    const now = new Date(), end = new Date(Date.now() + 30 * 864e5);
    const f = formEl([{ name: 'vehicleId', label: t('f.plate'), type: 'select', options: veh.map((v) => ({ v: v.id, l: v.plate_no })) }, { name: 'validFrom', label: t('f.from'), type: 'datetime-local', value: now.toISOString().slice(0, 16) }, { name: 'validTo', label: t('f.to'), type: 'datetime-local', value: end.toISOString().slice(0, 16) }]);
    modal(`${t('d.authorize')} — ${d.full_name}`, f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const v = f.values(); const x = await guard(() => api.post('/api/driver-authorizations', { driverId: d.id, vehicleId: v.vehicleId, validFrom: new Date(v.validFrom).toISOString(), validTo: new Date(v.validTo).toISOString() }), t('common.saved')); return !!x; } }, { label: t('common.cancel') }]);
  }
  function add() {
    const f = formEl([{ name: 'fullName', label: t('f.name'), required: true }, { name: 'phone', label: t('f.phone'), required: true, dir: 'ltr' }, { name: 'username', label: t('login.user'), required: true, dir: 'ltr' }, { name: 'password', label: t('login.pass'), type: 'password', required: true },
      { name: 'governorateId', label: t('f.gov'), type: 'select', optional: true, options: opts(ref.governorates, lang) }, { name: 'employeeNo', label: t('f.empNo') }, { name: 'orgUnit', label: t('v.orgUnit') }]);
    modal(t('d.add'), f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.post('/api/drivers', f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  await load();
  const importDrivers = () => csvImporter({ api, t, title: 'imp.drivers', endpoint: '/api/drivers/import', file: 'drivers', cols: ['username', 'fullName', 'phone', 'employeeNo', 'governorate', 'language', 'password'], example: 'driver.ali,Ali Hassan,07701234567,E-101,KRB,ar,', keyLabel: 'login.user', showCredentials: true, onDone: load });
  const importAuths = () => csvImporter({ api, t, title: 'imp.auths', endpoint: '/api/driver-authorizations/import', file: 'authorizations', cols: ['driver', 'plate', 'validFrom', 'validTo'], example: 'driver.ali,ABC-1234,2027-01-01,2027-12-31', keyLabel: 'imp.key', onDone: load });
  return h('div', {}, h('div', { class: 'row sb' }, h('h1', {}, t('nav.drivers')), can('master.write') ? h('div', { class: 'row' }, h('button', { class: 'btn', onclick: importDrivers }, t('imp.drivers')), h('button', { class: 'btn', onclick: importAuths }, t('imp.auths')), h('button', { class: 'btn gold', onclick: add }, '+ ', t('d.add'))) : null), out);
}

export async function stations({ api, t, can, lang }) {
  const ref = await api.get('/api/ref');
  const out = h('div', {});
  async function load() {
    const [st, pumps] = await Promise.all([api.get('/api/stations'), api.get('/api/pumps')]);
    out.replaceChildren(table([{ label: t('f.code'), key: 'code' }, { label: t('f.name'), render: (r) => lang === 'ar' ? r.name_ar : r.name_en }, { label: t('f.gov'), render: (r) => lang === 'ar' ? r.gov_ar : r.gov_en }, { label: t('s.address'), render: (r) => r.address || h('span', { class: 'badge warn' }, t('s.missing')) },
      { label: t('s.hours'), render: (r) => r.working_hours || '—' }, { label: t('f.status'), render: (r) => sBadge(r.status) }, { label: '', render: (r) => can('master.write') ? h('button', { class: 'btn sm', onclick: () => edit(r) }, t('common.edit')) : '' }], st),
      h('h2', { style: 'margin-top:1.2rem' }, t('s.pumps')), table([{ label: t('f.station'), render: (r) => st.find((s) => s.id === r.station_id)?.code }, { label: t('f.pump'), key: 'pump_no' }, { label: t('f.fuel'), key: 'fuel_code' }, { label: t('s.serial'), key: 'serial_no' }, { label: t('s.reading'), num: true, render: (r) => num(r.cumulative_reading) }, { label: t('f.status'), render: (r) => sBadge(r.status) },
        { label: '', render: (r) => can('master.write') ? h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => pumpEvent(r) }, t('s.event')), h('button', { class: 'btn sm', onclick: async () => { await guard(() => api.put(`/api/pumps/${r.id}/status`, { status: r.status === 'active' ? 'maintenance' : 'active' }), t('common.saved')); load(); } }, r.status === 'active' ? t('s.toMaint') : t('s.toActive'))) : '' }], pumps),
      can('master.write') ? h('div', { class: 'row', style: 'margin-top:.8rem' }, h('button', { class: 'btn', onclick: () => addPump(st) }, '+ ', t('s.addPump')), h('button', { class: 'btn', onclick: () => addTank(st) }, '+ ', t('s.addTank'))) : null);
  }
  function edit(r) {
    const f = formEl([{ name: 'address', label: t('s.address'), value: r.address, full: true }, { name: 'lat', label: 'Lat', type: 'number', step: '0.000001', value: r.lat }, { name: 'lng', label: 'Lng', type: 'number', step: '0.000001', value: r.lng }, { name: 'workingHours', label: t('s.hours'), value: r.working_hours }]);
    modal(`${t('common.edit')} — ${r.code}`, f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.put('/api/stations/' + r.id, f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  function addPump(st) {
    const f = formEl([{ name: 'stationId', label: t('f.station'), type: 'select', options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'fuelTypeId', label: t('f.fuel'), type: 'select', options: opts(ref.fuelTypes, lang) }, { name: 'pumpNo', label: t('f.pump'), required: true }, { name: 'serialNo', label: t('s.serial') }, { name: 'initialReading', label: t('s.reading'), type: 'number', step: '0.001' }]);
    modal(t('s.addPump'), f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.post('/api/pumps', f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  function addTank(st) {
    const f = formEl([{ name: 'stationId', label: t('f.station'), type: 'select', options: st.map((s) => ({ v: s.id, l: s.code })) }, { name: 'fuelTypeId', label: t('f.fuel'), type: 'select', options: opts(ref.fuelTypes, lang) }, { name: 'tankNo', label: t('s.tankNo'), required: true }, { name: 'capacityLiters', label: t('v.tank'), type: 'number', step: '0.001' }]);
    modal(t('s.addTank'), f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.post('/api/tanks', f.values()), t('common.saved')); return !!x; } }, { label: t('common.cancel') }]);
  }
  function pumpEvent(p) {
    const f = formEl([{ name: 'kind', label: t('f.kind'), type: 'select', options: ['calibration', 'reset', 'replacement', 'maintenance', 'note'].map((v) => ({ v, l: t('pe.' + v) })) }, { name: 'readingAfter', label: t('s.newReading'), type: 'number', step: '0.001' }, { name: 'notes', label: t('f.notes'), type: 'textarea', full: true }]);
    modal(`${t('s.event')} — ${p.pump_no}`, f.el, [{ label: t('common.save'), cls: 'pri', run: async () => { const x = await guard(() => api.post(`/api/pumps/${p.id}/events`, f.values()), t('common.saved')); if (x) { load(); return true; } return false; } }, { label: t('common.cancel') }]);
  }
  await load();
  return h('div', {}, h('h1', {}, t('nav.stations')), out);
}

function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',' || ch === ';') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((c) => c.trim())) rows.push(row); row = []; }
    else cur += ch;
  }
  row.push(cur); if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

/** Generic validated CSV import: dry run first (every row checked, nothing saved on any error), then commit. */
function csvImporter({ api, t, title, endpoint, file, cols, example, keyLabel, showCredentials, onDone }) {
  const input = h('input', { type: 'file', accept: '.csv,text/csv' }), report = h('div', {}); let rows = null;
  const tpl = h('a', { class: 'btn sm', download: `${file}-template.csv`, href: 'data:text/csv;charset=utf-8,' + encodeURIComponent(cols.join(',') + '\n' + example + '\n') }, t('imp.template'));
  input.addEventListener('change', async () => {
    const all = parseCsv((await input.files[0].text()).replace(/^\uFEFF/, '')); const head = (all[0] || []).map((x) => x.trim());
    if (!cols.filter((c) => c !== 'password' && c !== 'language' && c !== 'employeeNo').every((c) => head.includes(c))) { report.replaceChildren(h('p', { class: 'bad' }, t('imp.badHeader', { cols: cols.join(', ') }))); rows = null; return; }
    rows = all.slice(1).map((r) => Object.fromEntries(head.map((c, i) => [c, (r[i] ?? '').trim()])));
    const res = await guard(() => api.post(endpoint, { rows, dryRun: true })); if (!res) return;
    report.replaceChildren(res.ok ? h('p', {}, badge(t('imp.ok', { n: res.valid }), 'ok')) : h('div', {}, h('p', { class: 'bad' }, t('imp.problems', { n: res.problems.length })),
      table([{ label: t('imp.line'), num: true, render: (r) => String(r.line) }, { label: t(keyLabel), render: (r) => h('span', { class: 'ltr' }, r.key ?? r.plate) }, { label: t('imp.error'), render: (r) => t('imp.' + r.error) }], res.problems)));
    if (!res.ok) rows = null;
  });
  modal(t(title), h('div', {}, h('p', { class: 'muted' }, t('imp.help', { cols: cols.join(', ') })), tpl, h('div', { style: 'margin:.6rem 0' }, input), report),
    [{ label: t('imp.run'), cls: 'pri', run: async () => {
      if (!rows) return false;
      const res = await guard(() => api.post(endpoint, { rows, dryRun: false }), t('common.saved')); if (!res || !res.ok) return false;
      onDone?.();
      if (showCredentials && res.credentials?.length) {
        const csv = 'username,temporaryPassword\n' + res.credentials.map((c) => `${c.username},${c.temporaryPassword}`).join('\n') + '\n';
        modal(t('imp.credsTitle'), h('div', {}, h('p', { class: 'bad' }, t('imp.credsWarn')), h('a', { class: 'btn pri', download: 'driver-credentials.csv', href: 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv) }, t('imp.credsDownload'))), [{ label: t('common.close') }]);
      }
      return true;
    } }, { label: t('common.cancel') }]);
}
