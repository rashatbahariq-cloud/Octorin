import type { ReactNode } from 'react';
export interface NavItem { id: string; label: string }
export default function Shell({ title, sub, nav, page, setPage, who, onLogout, children }: { title: string; sub: string; nav: NavItem[]; page: string; setPage: (p: string) => void; who: string; onLogout: () => void; children: ReactNode }) {
  return (
    <div className="shell">
      <aside className="side">
        <h1>{title}</h1><small>{sub}</small>
        <nav>{nav.map((n) => <a key={n.id} className={page === n.id ? 'on' : ''} onClick={() => setPage(n.id)} role="link" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setPage(n.id)}>{n.label}</a>)}</nav>
        <div className="who">{who}</div><button className="sec sm" onClick={onLogout}>تسجيل الخروج</button>
      </aside>
      <main>{children}</main>
    </div>
  );
}
