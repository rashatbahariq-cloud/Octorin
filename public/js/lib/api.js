// Thin API client. Token lives in localStorage so a field device survives reloads; the server can revoke it at any moment.
const KEY = (app) => `mrs.${app}.session`;
export const deviceUid = () => {
  let d = localStorage.getItem('mrs.device');
  if (!d) { d = 'web-' + crypto.randomUUID(); localStorage.setItem('mrs.device', d); }
  return d;
};
export class ApiError extends Error { constructor(status, body) { super(body?.message || body?.error || 'Error'); this.status = status; this.code = body?.error; this.details = body?.details; } }

export function session(app) { try { return JSON.parse(localStorage.getItem(KEY(app))) || null; } catch { return null; } }
export function saveSession(app, s) { s ? localStorage.setItem(KEY(app), JSON.stringify(s)) : localStorage.removeItem(KEY(app)); }

export function makeApi(app, { onUnauthorized } = {}) {
  async function call(method, url, body, opts = {}) {
    const s = session(app);
    let res;
    try {
      res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(s?.token ? { Authorization: 'Bearer ' + s.token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: opts.signal });
    } catch (e) { const err = new ApiError(0, { error: 'NETWORK', message: 'Network unavailable' }); err.offline = true; throw err; }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (res.status === 401 && s && onUnauthorized) onUnauthorized();
    if (!res.ok) throw new ApiError(res.status, typeof data === 'object' ? data : { message: data });
    return data;
  }
  return { get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), put: (u, b = {}) => call('PUT', u, b), del: (u) => call('DELETE', u), raw: call };
}
export const qstr = (o) => Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
