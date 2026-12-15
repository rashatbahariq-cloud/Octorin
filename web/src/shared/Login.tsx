import { useState } from 'react';
import type { Client } from './client';
import { Msg, useAction } from './ui';

interface Props { client: Client; title: string; subtitle: string; kind: 'tenant' | 'email'; loginPath: string; mfaBase: string }

/** Password → (TOTP) → session. Accounts that must use MFA but have not enrolled get an enrolment-only session and are walked through setup. */
export default function Login({ client, title, subtitle, kind, loginPath, mfaBase }: Props) {
  const [f, setF] = useState({ tenant: '', email: '', username: '', password: '', totp: '' });
  const [needTotp, setNeedTotp] = useState(false);
  const [enrol, setEnrol] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const a = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    await a.run(async () => {
      try {
        const body = kind === 'tenant' ? { tenant: f.tenant.trim(), username: f.username.trim(), password: f.password, ...(f.totp ? { totp: f.totp } : {}) } : { email: f.email.trim(), password: f.password, ...(f.totp ? { totp: f.totp } : {}) };
        const s = await client.anon('POST', loginPath, body);
        if (s.mfaSetupRequired) { client.setSession(s); const m = await client.post(`${mfaBase}/setup`); setEnrol({ secret: m.secret, uri: m.otpauthUri ?? m.uri }); return; }
        client.setSession(s);
      } catch (err: any) { if (err.code === 'mfa_required') setNeedTotp(true); throw err; }
    }, '');
  };

  const enable = async (e: React.FormEvent) => {
    e.preventDefault();
    await a.run(async () => { await client.post(`${mfaBase}/enable`, { code }); client.setSession(null); setEnrol(null); setNeedTotp(true); setF((x) => ({ ...x, totp: '' })); }, 'تم تفعيل المصادقة الثنائية. سجّل الدخول الآن برمز التطبيق.');
  };

  return (
    <div className="login card">
      <h1>{title}</h1><p>{subtitle}</p>
      {enrol ? (
        <form onSubmit={enable}>
          <p>هذا الحساب يتطلب مصادقة ثنائية. أضف المفتاح التالي في تطبيق المصادقة (Google Authenticator أو ما يماثله) ثم أدخل الرمز المكوّن من 6 أرقام.</p>
          <label>مفتاح الإعداد<input readOnly className="mono" value={enrol.secret} onFocus={(e) => e.target.select()} /></label>
          <label>رابط otpauth<input readOnly className="mono" value={enrol.uri} onFocus={(e) => e.target.select()} /></label>
          <label>الرمز<input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <button disabled={a.busy}>تفعيل</button>
        </form>
      ) : (
        <form onSubmit={submit}>
          {kind === 'tenant' ? <><label>رمز المعمل<input autoFocus required value={f.tenant} onChange={set('tenant')} dir="ltr" /></label>
            <label>اسم المستخدم<input required value={f.username} onChange={set('username')} dir="ltr" autoComplete="username" /></label></>
            : <label>البريد الإلكتروني<input type="email" autoFocus required value={f.email} onChange={set('email')} dir="ltr" autoComplete="username" /></label>}
          <label>كلمة المرور<input type="password" required value={f.password} onChange={set('password')} autoComplete="current-password" /></label>
          {needTotp ? <label>رمز المصادقة الثنائية<input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required value={f.totp} onChange={set('totp')} dir="ltr" /></label> : null}
          <button disabled={a.busy}>دخول</button>
        </form>
      )}
      <Msg error={a.error} ok={a.ok} />
    </div>
  );
}
