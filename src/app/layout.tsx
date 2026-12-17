import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import './globals.css';
import { LocaleProvider } from '@/lib/client';
export const metadata: Metadata = { title: 'TBOO ERP', description: 'TBOO Business Management System', manifest: '/manifest.webmanifest', icons: { icon: '/icon.svg', apple: '/icon-192.png' }, appleWebApp: { capable: true, title: 'TBOO', statusBarStyle: 'black-translucent' } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#0f1b3a' };
export default async function Root({ children }: { children: React.ReactNode }) {
  const locale = ((await cookies()).get('locale')?.value === 'en' ? 'en' : 'ar') as 'ar' | 'en';
  return (<html lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}><body className="min-h-screen"><LocaleProvider initial={locale}>{children}</LocaleProvider></body></html>);
}
