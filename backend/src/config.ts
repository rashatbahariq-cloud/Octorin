// All configuration comes from the environment. No secrets in code (dev defaults are for local/CI only
// and are refused when NODE_ENV=production).
const env = process.env;
const prod = env.NODE_ENV === 'production';

function secret(name: string, devDefault: string): string {
  const v = env[name];
  if (v) return v;
  if (prod) throw new Error(`Missing required secret ${name}`);
  return devDefault;
}

export const config = {
  env: env.NODE_ENV ?? 'development',
  port: Number(env.PORT ?? 8080),
  // Migration/owner connection (superuser or schema owner). Never used by the API at runtime.
  ownerDatabaseUrl: secret('OWNER_DATABASE_URL', 'postgres://postgres:postgres@127.0.0.1:5432/octorin'),
  appDbPassword: secret('APP_DB_PASSWORD', 'octorin_app_dev'),
  platformDbPassword: secret('PLATFORM_DB_PASSWORD', 'octorin_platform_dev'),
  dbHost: env.DB_HOST ?? '127.0.0.1',
  dbPort: Number(env.DB_PORT ?? 5432),
  dbName: env.DB_NAME ?? 'octorin',
  dbUserSuffix: env.DB_USER_SUFFIX ?? '',          // e.g. '.<project-ref>' for a pooled Supabase connection
  dbSsl: env.DB_SSL === 'true',                  // managed Postgres over TLS
  dbPoolMax: Number(env.DB_POOL_MAX ?? 20),      // keep tiny on serverless hosts
  jwtSecret: secret('JWT_SECRET', 'dev-only-jwt-secret-change-me-0123456789'),
  platformJwtSecret: secret('PLATFORM_JWT_SECRET', 'dev-only-platform-jwt-secret-0123456789'),
  mfaEncKey: secret('MFA_ENC_KEY', 'dev-only-mfa-encryption-key-change-me'),
  loginRateLimitMax: Number(env.LOGIN_RATE_LIMIT_MAX ?? 10),
  accessTtlSeconds: Number(env.ACCESS_TTL_SECONDS ?? 900),
  refreshTtlDays: Number(env.REFRESH_TTL_DAYS ?? 30),
  uploadDir: env.UPLOAD_DIR ?? './data/uploads',
  webAppDir: env.WEB_APP_DIR || undefined,        // built Flutter web app (mobile/build/web) served at /app/ from the same origin as the API
  chromiumPath: env.CHROMIUM_PATH || undefined,   // PDF rendering (Chromium via playwright-core)
  maxUploadBytes: Number(env.MAX_UPLOAD_BYTES ?? 10 * 1024 * 1024),
  corsOrigins: (env.CORS_ORIGINS ?? '').split(',').filter(Boolean),
};
