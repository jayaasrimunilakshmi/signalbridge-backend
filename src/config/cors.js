const PRODUCTION_FRONTEND_ORIGINS = ['https://signalbridge-frontend.vercel.app'];
const VERCEL_PREVIEW_PATTERN = /^https:\/\/signalbridge-frontend(?:-[a-z0-9-]+)?\.vercel\.app$/i;

function normalizeOrigin(origin = '') {
  return String(origin).trim().replace(/\/+$/, '');
}

export function getAllowedOrigins() {
  const configuredRaw = [process.env.ALLOWED_ORIGINS, process.env.FRONTEND_URL]
    .filter(Boolean)
    .join(',');

  const configured = configuredRaw
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);

  const defaults =
    process.env.NODE_ENV === 'production'
      ? PRODUCTION_FRONTEND_ORIGINS
      : [...PRODUCTION_FRONTEND_ORIGINS, 'http://localhost:5173', 'http://127.0.0.1:5173'];

  return Array.from(new Set([...configured, ...defaults]));
}

export function buildCorsOptions() {
  const allowedOrigins = getAllowedOrigins();

  return {
    origin(origin, callback) {
      // Allow server-to-server / curl / same-origin requests with no Origin header
      if (!origin) return callback(null, true);
      const normalized = normalizeOrigin(origin);
      if (allowedOrigins.includes(normalized) || VERCEL_PREVIEW_PATTERN.test(normalized)) {
        return callback(null, true);
      }
      console.warn(`[CORS] Blocked disallowed origin: ${origin}`);
      return callback(new Error(`Origin ${origin} not allowed by CORS policy`), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Requested-With', 'Authorization'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 86400,
  };
}
