import { h, toast, errMsg, guard, sha256Hex, badge, table, modal } from '../lib/ui.js';
import * as off from '../lib/offline.js';
import { hasVault, wipe } from '../lib/vault.js';
import { kv } from '../lib/idb.js';
import { num, dt } from '../lib/i18n.js';

const b64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };

export default async function ({ api, t }) {
  const box = h('div', {});
  let data = null, pin = sessionStorage.getItem('mrs.pin') || '';

  async function unlock() {
    if (data) return true;
    if (!(await hasVault())) return false;
    if (!pin) return false;
    try { data = await off.loadPermits(pin); return true; } catch { pin = ''; sessionStorage.removeItem('mrs.pin'); toast(t('off.badPin'), 'bad'); return false; }
  }

  async function draw() {
    const vault = await hasVault();
    const ok = await unlock();
    const pendingRows = await off.list();
    const parts = [];
    if (!vault || !ok) {
      const p = h('input', { type: 'password', inputmode: 'numeric', dir: 'ltr', autocomplete: 'off', placeholder: t('off.pin') });
      parts.push(h('div', { class: 'card' }, h('h2', {}, vault ? t('off.unlock') : t('off.setup')), h('p', { class: 'muted' }, vault ? t('off.unlockHelp') : t('off.setupHelp')), h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:180px' }, p),
        h('button', { class: 'btn pri', onclick: async () => {
          if (p.value.length < 6) return toast(t('off.pinShort'), 'bad');
          pin = p.value; sessionStorage.setItem('mrs.pin', pin);
          if (!vault) { const n = await guard(() => off.refreshPermits(api, pin)); if (n == null) return; toast(t('off.cached', { n }), 'ok'); }
          draw();
        } }, vault ? t('off.unlockBtn') : t('off.setupBtn')),
        vault ? h('button', { class: 'btn bad', onclick: async () => { if (confirm(t('off.wipeConfirm'))) { await wipe(); pin = ''; sessionStorage.removeItem('mrs.pin'); data = null; draw(); } } }, t('off.wipe')) : null)));
    } else {
      parts.push(h('div', { class: 'row sb card' }, h('span', {}, t('off.permits', { n: data.permits.length })),
        h('button', { class: 'btn', onclick: async () => { const n = await guard(() => off.refreshPermits(api, pin)); if (n != null) { data = await off.loadPermits(pin); toast(t('off.cached', { n }), 'ok'); draw(); } } }, '↻ ', t('off.refresh')),
        h('button', { class: 'btn', onclick: () => { sessionStorage.removeItem('mrs.pin'); data = null; pin = ''; draw(); } }, '🔒 ', t('off.lock'))));
      parts.push(fillForm());
    }
    parts.push(h('h3', { style: 'margin-top:1rem' }, t('off.outbox')),
      table([{ label: t('f.plate'), render: (r) => r.plate }, { label: t('st.actual'), num: true, render: (r) => num(r.payload.liters) }, { label: t('f.date'), render: (r) => dt(r.payload.occurredAt) },
        { label: t('f.status'), render: (r) => r.state === 'conflict' ? badge(`${t('conn.conflict')}: ${r.reason}`, 'bad') : badge(t('off.queued'), 'warn') }], pendingRows, { empty: t('off.outboxEmpty') }),
      h('div', { class: 'row', style: 'margin-top:.6rem' }, h('button', { class: 'btn pri', onclick: async () => { const r = await guard(() => off.flush(api)); if (r) { toast(t('offline.synced', { n: r.sent }), r.conflicts ? 'bad' : 'ok'); window.__refresh?.(); } } }, t('off.syncNow'))));
    box.replaceChildren(...parts);
  }

  function fillForm() {
    const usable = data.permits.filter((p) => new Date(p.payload.valid_from) <= new Date());
    if (!usable.length) return h('div', { class: 'card muted' }, t('off.noPermits'));
    const permit = h('select', {}, usable.map((p, i) => h('option', { value: i }, `${p.payload.plate_no} · ${p.payload.auth_no} · ≤ ${num(p.payload.max_liters)} L`)));
    const driver = h('select', {}); const pump = h('select', {});
    const fillSel = () => {
      const p = usable[permit.value].payload;
      driver.replaceChildren(...p.driver_ids.map((id) => h('option', { value: id }, data.names[id] || id.slice(0, 8))));
      pump.replaceChildren(...data.pumps.filter((x) => x.fuel_type_id === p.fuel_type_id).map((x) => h('option', { value: x.id }, x.pump_no)));
    };
    permit.onchange = fillSel; fillSel();
    const liters = h('input', { type: 'number', step: '0.001', dir: 'ltr', inputmode: 'decimal' }), before = h('input', { type: 'number', step: '0.001', dir: 'ltr', inputmode: 'decimal' }), after = h('input', { type: 'number', step: '0.001', dir: 'ltr', inputmode: 'decimal' }), odo = h('input', { type: 'number', step: '0.1', dir: 'ltr' });
    const photo = h('input', { type: 'file', accept: 'image/*', capture: 'environment' });
    return h('div', { class: 'card' }, h('h2', {}, t('off.newFill')), h('p', { class: 'muted' }, t('off.fillHelp')),
      h('div', { class: 'form' }, h('div', { class: 'fld' }, h('label', {}, t('off.permit')), permit), h('div', { class: 'fld' }, h('label', {}, t('f.driver')), driver), h('div', { class: 'fld' }, h('label', {}, t('f.pump')), pump), h('div', { class: 'fld' }, h('label', {}, t('st.actual')), liters),
        h('div', { class: 'fld' }, h('label', {}, t('st.before')), before), h('div', { class: 'fld' }, h('label', {}, t('st.after')), after), h('div', { class: 'fld' }, h('label', {}, t('st.odometer')), odo), h('div', { class: 'fld' }, h('label', {}, t('st.photo')), photo)),
      h('button', { class: 'btn pri', onclick: async () => {
        const pm = usable[permit.value]; const p = pm.payload;
        const used = (await kv.get('uses:' + p.auth_no)) || 0;
        if (new Date() > new Date(p.valid_to)) return toast(t('off.expired'), 'bad');
        if (used >= p.max_uses) return toast(t('off.usedUp'), 'bad');
        if (!(Number(liters.value) > 0) || Number(liters.value) > Number(p.max_liters)) return toast(t('off.overMax'), 'bad');
        if (!photo.files[0]) return toast(t('st.photoRequired'), 'bad');
        if (Number(after.value) < Number(before.value)) return toast(t('off.badMeter'), 'bad');
        const buf = await photo.files[0].arrayBuffer(); const sha = await sha256Hex(buf);
        let gps; try { gps = await new Promise((res) => navigator.geolocation.getCurrentPosition((x) => res({ lat: x.coords.latitude, lng: x.coords.longitude }), () => res(undefined), { timeout: 3000 })); } catch {}
        await off.queueFill({ clientUuid: crypto.randomUUID(), kind: 'offline_fill', plate: p.plate_no, photoB64: b64(buf), photoMime: photo.files[0].type,
          payload: { authNo: p.auth_no, authSignature: pm.signature, driverId: driver.value, liters: liters.value, pumpId: pump.value, pumpBefore: before.value, pumpAfter: after.value, odometer: odo.value || undefined, occurredAt: new Date().toISOString(), evidence: [{ kind: 'pump_photo', sha256: sha }], gps } });
        await kv.set('uses:' + p.auth_no, used + 1);
        toast(t('off.saved'), 'ok'); liters.value = before.value = after.value = ''; draw();
        navigator.onLine && window.dispatchEvent(new Event('online'));
      } }, t('off.save')));
  }
  await draw();
  return h('div', {}, h('h1', {}, t('nav.offline')), box);
}
