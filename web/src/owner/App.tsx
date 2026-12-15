import { useEffect, useState } from 'react';
import { api } from './api';
import Login from '../shared/Login';
import Shell, { type NavItem } from '../shared/Shell';
import { Overview, Sales, Purchases, Parties, Inventory, Cash, Expenses, Approvals, Production, Users, Audit, Support, Voice, Settings } from './pages';

const NAV: (NavItem & { perm?: string })[] = [
  { id: 'overview', label: 'نظرة عامة' }, { id: 'sales', label: 'المبيعات', perm: 'sales.view' }, { id: 'purchases', label: 'المشتريات', perm: 'purchases.view' },
  { id: 'customers', label: 'الزبائن', perm: 'customers.view' }, { id: 'suppliers', label: 'الموردون', perm: 'suppliers.view' }, { id: 'inventory', label: 'المخزون', perm: 'inventory.view' },
  { id: 'production', label: 'الإنتاج', perm: 'production.view' }, { id: 'cash', label: 'الصناديق', perm: 'cash.view' }, { id: 'expenses', label: 'المصروفات', perm: 'expenses.create' },
  { id: 'approvals', label: 'الموافقات', perm: 'approvals.decide' }, { id: 'voice', label: 'الإدخال الصوتي', perm: 'voice.use' },
  { id: 'users', label: 'المستخدمون', perm: 'users.manage' }, { id: 'audit', label: 'سجل التدقيق', perm: 'audit.view' }, { id: 'support', label: 'الدعم الفني', perm: 'support.grant' }, { id: 'settings', label: 'الإعدادات' },
];

export default function App() {
  const [, force] = useState(0);
  useEffect(() => api.subscribe(() => force((n) => n + 1)), []);
  const [page, setPage] = useState(() => location.hash.slice(1) || 'overview');
  useEffect(() => { location.hash = page; }, [page]);
  const s = api.session;
  if (!s?.accessToken || s.mfaSetupRequired) return <Login client={api} kind="tenant" title="SAAS BY OCTORIN" subtitle="لوحة مالك المعمل" loginPath="/v1/auth/login" mfaBase="/v1/auth/mfa" />;
  const perms = new Set<string>(s.user?.permissions ?? []);
  const nav = NAV.filter((n) => !n.perm || perms.has(n.perm));
  const logout = async () => { try { await api.post('/v1/auth/logout'); } catch { /* session may already be gone */ } api.setSession(null); };
  const P = { perms };
  return (
    <Shell title="SAAS BY OCTORIN" sub={s.tenant?.nameAr ?? ''} nav={nav} page={page} setPage={setPage} who={`${s.user?.fullName ?? ''} (${s.user?.username ?? ''})`} onLogout={logout}>
      {page === 'overview' && <Overview {...P} currency={s.tenant?.currency} />}
      {page === 'sales' && <Sales />}{page === 'purchases' && <Purchases />}
      {page === 'customers' && <Parties kind="customers" />}{page === 'suppliers' && <Parties kind="suppliers" />}
      {page === 'inventory' && <Inventory />}{page === 'production' && <Production />}{page === 'cash' && <Cash />}
      {page === 'expenses' && <Expenses {...P} />}{page === 'approvals' && <Approvals />}{page === 'voice' && <Voice />}
      {page === 'users' && <Users />}{page === 'audit' && <Audit />}{page === 'support' && <Support />}{page === 'settings' && <Settings {...P} />}
    </Shell>
  );
}
