'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, useL, Field } from '@/lib/client';
export default function Login() {
  const { t, setLocale, locale } = useL(); const router = useRouter();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setErr('');
    try { await api('/api/auth/login', { body: { email, password } }); router.replace('/'); } catch (x: any) { setErr(x.message); } finally { setBusy(false); } };
  return (<main className="min-h-screen grid place-items-center bg-navy-950 p-4">
    <form onSubmit={submit} className="w-full max-w-sm card space-y-4 bg-ivory">
      <h1 className="text-2xl font-bold text-navy-900">TBOO</h1><p className="text-sm text-navy-700">{t('app')}</p>
      <Field label={t('email')}><input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
      <Field label={t('password')}><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
      {err && <p className="text-sm text-red-700" role="alert">{err}</p>}
      <button className="btn btn-gold w-full" disabled={busy}>{t('login')}</button>
      <button type="button" className="text-xs underline text-navy-700" onClick={() => setLocale(locale === 'ar' ? 'en' : 'ar')}>{t('language')}</button>
    </form></main>);
}
