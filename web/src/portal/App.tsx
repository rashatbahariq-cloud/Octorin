import { useEffect, useState } from 'react';
import { api } from './api';
import Login from '../shared/Login';
import Shell, { type NavItem } from '../shared/Shell';
import { Dashboard, Tenants, Invoices, Tickets, Releases, Audit } from './pages';

const NAV: (NavItem & { cap?: string })[] = [
  { id: 'dashboard', label: 'لوحة التشغيل' }, { id: 'tenants', label: 'المعامل (العملاء)' }, { id: 'invoices', label: 'الفواتير والمدفوعات', cap: 'billing.manage' },
  { id: 'tickets', label: 'تذاكر الدعم', cap: 'tickets.manage' }, { id: 'releases', label: 'الإصدارات' }, { id: 'audit', label: 'سجل التدقيق', cap: 'audit.view' },
];
export default function App() {
  const [, force] = useState(0); useEffect(() => api.subscribe(() => force((n) => n + 1)), []);
  const [page, setPage] = useState(() => location.hash.slice(1) || 'dashboard'); useEffect(() => { location.hash = page; }, [page]);
  const s = api.session;
  if (!s?.accessToken || s.mfaSetupRequired) return <Login client={api} kind="email" title="SAAS BY OCTORIN" subtitle="بوابة المطور — فريق أوكتورين فقط" loginPath="/platform/auth/login" mfaBase="/platform/auth/mfa" />;
  const caps = new Set<string>(s.user?.capabilities ?? []);
  const nav = NAV.filter((n) => !n.cap || caps.has(n.cap));
  const logout = async () => { try { await api.post('/platform/auth/logout'); } catch { /* already gone */ } api.setSession(null); };
  return (
    <Shell title="SAAS BY OCTORIN" sub="بوابة المطور" nav={nav} page={page} setPage={setPage} who={`${s.user?.fullName ?? ''} · ${s.user?.role ?? ''}`} onLogout={logout}>
      <div className="okmsg">لا تعرض هذه البوابة أي بيانات مالية أو تجارية للمعامل. الوصول لبيانات معمل يتم فقط عبر إذن مؤقت يمنحه المعمل نفسه.</div>
      {page === 'dashboard' && <Dashboard />}{page === 'tenants' && <Tenants caps={caps} />}{page === 'invoices' && <Invoices />}
      {page === 'tickets' && <Tickets />}{page === 'releases' && <Releases caps={caps} />}{page === 'audit' && <Audit />}
    </Shell>
  );
}
