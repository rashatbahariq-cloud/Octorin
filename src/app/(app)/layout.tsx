'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, useL, useMe } from '@/lib/client';
const NAV: Array<[string, string, Parameters<ReturnType<typeof useL>['t']>[0], string]> = [
  ['/', 'dashboard.view', 'dashboard', '◧'], ['/orders', 'orders.view', 'orders', '▤'], ['/products', 'catalog.view', 'products', '❖'], ['/inventory', 'inventory.view', 'inventory', '▦'],
  ['/customers', 'customers.view', 'customers', '☺'], ['/payments', 'payments.view', 'payments', '₪'], ['/finance', 'finance.view', 'finance', '∑'],
  ['/purchasing', 'purchasing.view', 'purchasing', '⇩'], ['/marketing', 'marketing.view', 'marketing', '✦'], ['/settings', 'settings.manage', 'settings', '⚙'],
];
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { t, locale, setLocale } = useL(); const path = usePathname(); const router = useRouter(); const me = useMe(); const [open, setOpen] = useState(false);
  const can = (p: string) => !!me.data && (me.data.perms.includes('*') || me.data.perms.includes(p));
  const nav = NAV.filter(([, p]) => can(p));
  return (<div className="min-h-screen md:flex">
    <header className="md:hidden flex items-center justify-between bg-navy-900 text-ivory p-3"><span className="font-bold text-gold">TBOO</span><button className="btn btn-ghost !text-ivory !border-ivory/30" onClick={() => setOpen(!open)} aria-label="menu">☰</button></header>
    <aside className={`${open ? 'block' : 'hidden'} md:block md:w-60 bg-navy-900 text-ivory md:min-h-screen p-3 space-y-1 shrink-0`}>
      <div className="hidden md:block px-3 py-4 text-xl font-bold text-gold">TBOO</div>
      {nav.map(([href, , key, icon]) => (<Link key={href} href={href} onClick={() => setOpen(false)} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-navy-700 ${(href === '/' ? path === '/' : path.startsWith(href)) ? 'bg-navy-700 text-gold' : ''}`}><span aria-hidden>{icon}</span>{t(key)}</Link>))}
      <div className="pt-4 border-t border-white/10 mt-4 space-y-1 text-sm">
        <div className="px-3 text-ivory/70">{me.data && (me.data as any).name}</div>
        <button className="w-full text-start rounded-lg px-3 py-2 hover:bg-navy-700" onClick={() => setLocale(locale === 'ar' ? 'en' : 'ar')}>{t('language')}</button>
        <button className="w-full text-start rounded-lg px-3 py-2 hover:bg-navy-700" onClick={async () => { await api('/api/auth/logout', { method: 'POST', body: {} }); router.replace('/login'); }}>{t('logout')}</button>
      </div></aside>
    <main className="flex-1 p-3 md:p-6 overflow-x-hidden">{children}</main></div>);
}
