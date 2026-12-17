export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.AUTO_MIGRATE === '1') {
    try { await (await import('./server/bootstrap')).autoSetup(); } catch (e) { console.error('autoSetup failed', e); }
  }
}
