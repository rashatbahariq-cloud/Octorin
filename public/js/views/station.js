import { h, toast, errMsg, guard, sBadge, sha256Hex, badge } from '../lib/ui.js';
import { canScan, scanOnce, scanFile } from '../lib/scan.js';
import { num, dt } from '../lib/i18n.js';

const b64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };

export default async function ({ api, t, lang }) {
  const box = h('div', {});
  let st = { step: 1 };
  const reset = () => { st = { step: 1 }; draw(); };

  async function pendingList() {
    const rows = await api.get('/api/fuel/transactions?status=pending_otp').catch(() => []);
    if (!rows.length) return null;
    return h('div', { class: 'card', style: 'margin-top:1rem' }, h('h3', {}, t('st.openOps')), h('div', { class: 'grid' }, rows.map((r) => h('div', { class: 'row sb' }, h('span', {}, h('b', { class: 'ltr' }, r.plate_no), ` · ${num(r.liters)} L · `, h('span', { class: 'ltr' }, r.tx_no)),
      h('button', { class: 'btn sm pri', onclick: () => { st = { step: 3, txId: r.id, plate: r.plate_no, liters: r.liters }; draw(); } }, t('st.enterCode'))))));
  }

  function step1() {
    const qr = h('input', { dir: 'ltr', placeholder: t('st.qrPlaceholder'), autocapitalize: 'none', autocomplete: 'off' });
    const video = h('video', { playsinline: true, muted: true, class: 'hidden', style: 'width:100%;max-width:420px;border-radius:12px;margin-top:.6rem' });
    let ctl;
    const lookup = async (code) => {
      ctl?.abort();
      const r = await guard(() => api.get('/api/fuel/lookup?qr=' + encodeURIComponent(code)));
      if (r) { st = { step: 1.5, qr: code.replace(/^MRS1:/, ''), ...r }; draw(); }
    };
    return h('div', { class: 'card' }, h('h2', {}, t('st.step1')), h('p', { class: 'muted' }, t('st.qrHelp')),
      h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:220px' }, qr), h('button', { class: 'btn pri', onclick: () => qr.value.trim() && lookup(qr.value.trim()) }, t('st.lookup')),
        canScan() ? h('button', { class: 'btn gold', onclick: async () => { video.classList.remove('hidden'); ctl = new AbortController(); try { const v = await scanOnce(video, ctl.signal); video.classList.add('hidden'); if (v) lookup(v); } catch (e) { video.classList.add('hidden'); toast(t('st.camDenied'), 'bad'); } } }, '📷 ', t('st.scan')) : null,
        (() => { const f = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden', onchange: async () => { const file = f.files[0]; if (!file) return; const v = await scanFile(file).catch(() => null); f.value = ''; if (v) lookup(v); else toast(t('st.noQrInPhoto'), 'bad'); } }); return h('span', {}, f, h('button', { class: 'btn', onclick: () => f.click() }, '🖼 ', t('st.scanPhoto'))); })()), video);
  }

  function step15() {
    const v = st.vehicle;
    const drv = h('select', {}, st.drivers.map((d) => h('option', { value: d.id }, `${d.full_name} · ${d.phone}`)));
    const liters = h('input', { type: 'number', step: '0.01', min: '0', inputmode: 'decimal', dir: 'ltr', placeholder: v.per_fill_limit_liters ? `≤ ${num(v.per_fill_limit_liters)}` : '' });
    return h('div', { class: 'card' }, h('h2', {}, t('st.step2')),
      h('div', { class: 'grid g2' }, h('div', {}, h('div', { class: 'muted' }, t('f.plate')), h('b', { class: 'ltr', style: 'font-size:1.3rem' }, v.plate_no), h('div', {}, lang === 'ar' ? v.fuel_ar : v.fuel_en), v.status !== 'active' ? badge(t('st.' + v.status), 'bad') : null, v.is_visitor ? badge(t('f.visitor'), 'info') : null),
        h('div', {}, h('div', { class: 'muted' }, t('v.tank')), h('b', {}, num(v.tank_capacity_liters)), h('div', { class: 'muted' }, t('v.perFill')), h('b', {}, num(v.per_fill_limit_liters)))),
      st.drivers.length ? h('div', { class: 'form', style: 'margin-top:.8rem' }, h('div', { class: 'fld' }, h('label', {}, t('f.driver')), drv), h('div', { class: 'fld' }, h('label', {}, t('st.requested')), liters)) : h('p', { class: 'badge bad' }, t('st.noDrivers')),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: reset }, t('common.cancel')),
        st.drivers.length ? h('button', { class: 'btn pri', onclick: async () => {
          const r = await guard(() => api.post('/api/fuel/authorize', { qrToken: st.qr, driverId: drv.value, liters: liters.value }));
          if (r) { st = { ...st, step: 2, request: r.request, price: r.price, driverId: drv.value, liters: liters.value }; draw(); }
        } }, t('st.authorize')) : null));
  }

  async function step2() {
    const pumps = (await api.get('/api/pumps?stationId=' + (st.request.station_id || ''))).filter((p) => p.fuel_type_id === st.request.fuel_type_id && p.status === 'active');
    const pump = h('select', {}, pumps.map((p) => h('option', { value: p.id, 'data-r': p.cumulative_reading }, `${p.pump_no}`)));
    const before = h('input', { type: 'number', step: '0.001', dir: 'ltr', inputmode: 'decimal', value: pumps[0]?.cumulative_reading ?? '' });
    pump.onchange = () => { before.value = pump.selectedOptions[0].dataset.r; };
    const after = h('input', { type: 'number', step: '0.001', dir: 'ltr', inputmode: 'decimal' });
    const liters = h('input', { type: 'number', step: '0.001', dir: 'ltr', inputmode: 'decimal', value: st.liters });
    const odo = h('input', { type: 'number', step: '0.1', dir: 'ltr', inputmode: 'decimal' });
    const diff = h('div', { class: 'muted' });
    const upd = () => { const d = Number(after.value) - Number(before.value); diff.textContent = after.value ? `${t('st.meterDiff')}: ${num(d)} L ${Math.abs(d - Number(liters.value)) > 0.5 ? '⚠ ' + t('st.mismatch') : ''}` : ''; };
    [after, before, liters].forEach((e) => e.addEventListener('input', upd));
    const photo = h('input', { type: 'file', accept: 'image/*', capture: 'environment' });
    const status = h('div', { class: 'muted' });
    st.txId ??= crypto.randomUUID();
    const send = async () => {
      if (!photo.files[0]) return toast(t('st.photoRequired'), 'bad');
      const buf = await photo.files[0].arrayBuffer();
      const sha = await sha256Hex(buf); let attachmentId;
      try { attachmentId = (await api.post('/api/attachments', { data: b64(buf), mime: photo.files[0].type || 'image/jpeg' })).id; } catch (e) { if (!e.offline) return toast(errMsg(e), 'bad'); }
      let gps; try { gps = await new Promise((res) => navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(undefined), { timeout: 4000 })); } catch {}
      const r = await guard(() => api.post('/api/fuel/confirm', { requestId: st.request.id, txId: st.txId, liters: liters.value, pumpId: pump.value, pumpBefore: before.value, pumpAfter: after.value, odometer: odo.value || undefined, evidence: [{ kind: 'pump_photo', sha256: sha, attachmentId }], gps }));
      if (r) { st = { ...st, step: 3, plate: st.vehicle.plate_no, liters: liters.value, held: r.status === 'pending_review' }; draw(); }
    };
    return h('div', { class: 'card' }, h('h2', {}, t('st.step3')), h('p', { class: 'muted' }, `${st.request.ref_no} · ${t('st.price')}: ${num(st.price)}`),
      h('div', { class: 'form' }, h('div', { class: 'fld' }, h('label', {}, t('f.pump')), pump), h('div', { class: 'fld' }, h('label', {}, t('st.actual')), liters), h('div', { class: 'fld' }, h('label', {}, t('st.before')), before), h('div', { class: 'fld' }, h('label', {}, t('st.after')), after),
        h('div', { class: 'fld' }, h('label', {}, t('st.odometer')), odo), h('div', { class: 'fld' }, h('label', {}, t('st.photo')), photo)), diff, status,
      h('div', { class: 'row', style: 'margin-top:.8rem' }, h('button', { class: 'btn', onclick: reset }, t('common.cancel')), h('button', { class: 'btn pri', onclick: send }, t('st.submit'))));
  }

  function step3() {
    const code = h('input', { class: 'big', inputmode: 'numeric', maxlength: 6, dir: 'ltr', autocomplete: 'one-time-code', style: 'max-width:340px;margin-inline:auto;display:block' });
    return h('div', { class: 'card' }, h('h2', {}, t('st.step4')), st.held ? h('p', { class: 'badge warn' }, t('st.held')) : null,
      h('p', {}, h('b', { class: 'ltr' }, st.plate), ` · ${num(st.liters)} L`), h('p', { class: 'muted' }, t('st.otpHelp')), code,
      h('div', { class: 'row', style: 'margin-top:.8rem;justify-content:center' },
        h('button', { class: 'btn pri', onclick: async () => {
          try { await api.post(`/api/fuel/${st.txId}/verify-otp`, { code: code.value }); toast(t('st.done'), 'ok'); reset(); }
          catch (e) { toast(errMsg(e), 'bad'); code.value = ''; }
        } }, t('st.verify')),
        h('button', { class: 'btn', onclick: async () => { await guard(() => api.post(`/api/fuel/${st.txId}/reissue-otp`), t('st.reissued')); } }, t('st.reissue')),
        h('button', { class: 'btn', onclick: reset }, t('st.later'))));
  }

  async function draw() {
    const body = st.step === 1 ? step1() : st.step === 1.5 ? step15() : st.step === 2 ? await step2() : step3();
    box.replaceChildren(h('div', { class: 'steps' }, [1, 2, 3, 4].map((i) => h('span', { class: Math.ceil(st.step) >= i ? 'on' : '' }))), body, ...(st.step === 1 ? [await pendingList()] : []));
  }
  await draw();
  return h('div', {}, h('h1', {}, t('nav.station')), box);
}
