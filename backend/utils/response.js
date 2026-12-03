// utils/response.js
// ============================================================
// Albarka Data — Response Helpers (v2 — enterprise grade)
// ============================================================
// Usage:
//   import { success, error, created, noContent, paginated, warn } from '../utils/response.js';
//
//   return success(res, { user }, 'Login successful');
//   return created(res, { order }, 'Order placed');
//   return error(res, 'Email already exists', 409, 'EMAIL_TAKEN', {
//     field: 'email', suggestion: 'Try logging in instead',
//   });
//   return paginated(res, users, { page: 1, limit: 20, total: 340 });
// ============================================================

/* ──────────────────────────────────────────────────────────
   INTERNAL HELPERS
   ────────────────────────────────────────────────────────── */

/**
 * Generate a short, sortable unique request ID.
 * Format: "req_" + base36 timestamp + random suffix.
 * @returns {string}
 */
function generateRequestId() {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `req_${ts}${rand}`;
}

/**
 * Deeply serialize a value into JSON-safe primitives.
 * Handles BigInt, Date, Buffer, Map, Set, Decimal-like objects.
 * @param {*} value
 * @returns {*}
 */
function toJSONSafe(value) {
  if (value === null || value === undefined) return value;

  // BigInt → string (JSON can't represent it)
  if (typeof value === 'bigint') return value.toString();

  // Date → ISO string
  if (value instanceof Date) return value.toISOString();

  // Buffer → base64 (never leak raw bytes as JSON arrays)
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return value.toString('base64');
  }

  // Decimal.js / big.js / similar — has toString() and a `d`/`e`/`s` or `c` prop
  if (
    typeof value === 'object' &&
    value !== null &&
    typeof value.toFixed === 'function' &&
    typeof value.toNumber === 'function'
  ) {
    return value.toString();
  }

  // Array → recurse
  if (Array.isArray(value)) return value.map(toJSONSafe);

  // Plain object → recurse
  if (typeof value === 'object') {
    // Map / Set
    if (value instanceof Map) {
      const out = {};
      for (const [k, v] of value.entries()) out[String(k)] = toJSONSafe(v);
      return out;
    }
    if (value instanceof Set) return Array.from(value).map(toJSONSafe);

    // Recurse object keys
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = toJSONSafe(value[key]);
    }
    return out;
  }

  return value;
}

/**
 * Compute elapsed time since a request started (in ms).
 * Falls back to 0 if `req._startTime` is missing.
 * @param {import('express').Request} req
 * @returns {number}
 */
function elapsedMs(req) {
  if (!req || !req._startTime) return 0;
  return Date.now() - req._startTime;
}

/**
 * Extract a request ID. Prefers `req.id` (from a middleware like
 * `express-request-id`), then `X-Request-Id` header, then generates one.
 * @param {import('express').Request} req
 * @returns {string}
 */
function requestIdFor(req) {
  if (req?.id) return String(req.id);
  if (req?.headers?.['x-request-id']) return String(req.headers['x-request-id']);
  return generateRequestId();
}

/**
 * Redact sensitive fields when in production.
 * Deeply walks objects and replaces keys matching the redaction list.
 * @param {*} value
 * @param {string[]} keys
 * @returns {*}
 */
function redact(value, keys = []) {
  if (!keys.length) return value;
  const keySet = new Set(keys.map((k) => k.toLowerCase()));

  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const out = {};
      for (const k of Object.keys(v)) {
        out[k] = keySet.has(k.toLowerCase()) ? '[REDACTED]' : walk(v[k]);
      }
      return out;
    }
    return v;
  };

  return walk(value);
}

const SENSITIVE_KEYS = [
  'password',
  'passwordhash',
  'password_hash',
  'pin',
  'pinhash',
  'pin_hash',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'secret',
  'apikey',
  'api_key',
  'authorization',
];

/**
 * Set standard response headers on every response.
 * @param {import('express').Response} res
 * @param {string} requestId
 * @param {number} durationMs
 */
function setStandardHeaders(res, requestId, durationMs) {
  try {
    res.setHeader('X-Request-Id', requestId);
    if (durationMs >= 0) {
      res.setHeader('X-Response-Time', `${durationMs}ms`);
    }
  } catch {
    /* headers already sent — ignore */
  }
}

/**
 * Default logging hook. Override via `setLogger()` if you use pino/winston.
 */
let _logger = {
  info: (...args) => console.log('[info]', ...args),
  warn: (...args) => console.warn('[warn]', ...args),
  error: (...args) => console.error('[error]', ...args),
};

/**
 * Replace the default logger (e.g., with pino, winston, or a custom sink).
 * @param {{info: Function, warn: Function, error: Function}} logger
 */
export function setLogger(logger) {
  if (logger && typeof logger.info === 'function') _logger = logger;
}

/* ──────────────────────────────────────────────────────────
   SUCCESS RESPONSES
   ────────────────────────────────────────────────────────── */

/**
 * Send a standard success response.
 *
 * @param {import('express').Response} res
 * @param {object} [data]        - Payload (serialized safely)
 * @param {string} [message]     - Human-readable message
 * @param {number} [status=200]  - HTTP status code
 * @param {object} [options]
 * @param {object} [options.meta]         - Extra metadata (pagination, hints)
 * @param {object} [options.links]        - HATEOAS-style links
 * @param {boolean} [options.includeMeta=true]
 * @returns {import('express').Response}
 */
export function success(
  res,
  data = {},
  message = 'Operation successful',
  status = 200,
  options = {}
) {
  const req = res.req;
  const requestId = requestIdFor(req);
  const durationMs = elapsedMs(req);

  setStandardHeaders(res, requestId, durationMs);

  const body = {
    success: true,
    message,
    data: toJSONSafe(data),
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
      durationMs,
      ...(options.meta || {}),
    },
  };

  if (options.links) body.links = options.links;
  if (options.includeMeta === false) delete body.meta;

  return res.status(status).json(body);
}

/**
 * 201 Created — includes a `Location` header when you know the resource URL.
 *
 * @param {import('express').Response} res
 * @param {object} [data]
 * @param {string} [message='Created']
 * @param {string|null} [location]   - URL of the created resource
 * @param {object} [options]
 * @returns {import('express').Response}
 */
export function created(res, data = {}, message = 'Created', location = null, options = {}) {
  if (location) {
    try {
      res.setHeader('Location', location);
    } catch {}
  }
  return success(res, data, message, 201, options);
}

/**
 * 202 Accepted — for async jobs (data purchase, batch refunds, etc.).
 *
 * @param {import('express').Response} res
 * @param {object} [data]            - Usually `{ reference }`
 * @param {string} [message='Accepted — processing in background']
 * @param {object} [options]
 * @param {string} [options.statusUrl]  - Poll URL for job status
 * @returns {import('express').Response}
 */
export function accepted(res, data = {}, message = 'Accepted — processing in background', options = {}) {
  const meta = options.statusUrl ? { statusUrl: options.statusUrl, ...(options.meta || {}) } : options.meta;
  return success(res, data, message, 202, { ...options, meta });
}

/**
 * 204 No Content — nothing to return (used for DELETE, cache invalidation).
 *
 * @param {import('express').Response} res
 * @returns {import('express').Response}
 */
export function noContent(res) {
  const req = res.req;
  const requestId = requestIdFor(req);
  const durationMs = elapsedMs(req);
  setStandardHeaders(res, requestId, durationMs);
  return res.status(204).end();
}

/**
 * Paginated success envelope. Auto-computes `totalPages` and `hasNext/hasPrev`.
 *
 * @param {import('express').Response} res
 * @param {any[]} items
 * @param {object} pagination
 * @param {number} pagination.page
 * @param {number} pagination.limit
 * @param {number} pagination.total
 * @param {string} [message='Operation successful']
 * @param {object} [options]
 * @returns {import('express').Response}
 */
export function paginated(
  res,
  items = [],
  { page = 1, limit = 20, total = 0 } = {},
  message = 'Operation successful',
  options = {}
) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.max(1, Number(limit) || 20);
  const totalPages = Math.ceil(total / safeLimit) || 1;

  const meta = {
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages,
      hasNext: safePage < totalPages,
      hasPrev: safePage > 1,
      ...(safePage < totalPages && { nextPage: safePage + 1 }),
      ...(safePage > 1 && { prevPage: safePage - 1 }),
    },
    ...(options.meta || {}),
  };

  return success(res, items, message, 200, { ...options, meta });
}

/* ──────────────────────────────────────────────────────────
   ERROR RESPONSES
   ────────────────────────────────────────────────────────── */

/**
 * Send a standard error response.
 *
 * Signature is **backward compatible**:
 *   error(res, 'message', 409, 'CODE', details)
 *
 * @param {import('express').Response} res
 * @param {string} [message='Something went wrong']
 * @param {number} [status=400]
 * @param {string|null} [code=null]
 * @param {object|string|null} [details=null]
 *   - object: field-level validation, suggestions, doc links, etc.
 *   - string: legacy field name (e.g. error(res, msg, 422, 'INVALID', 'email'))
 * @param {object} [options]
 * @param {boolean} [options.retryable=false]      - Can the client retry?
 * @param {number}  [options.retryAfterSeconds]    - Sets `Retry-After` header
 * @param {string}  [options.docUrl]               - Link to docs
 * @param {string}  [options.supportId]            - ID for support tickets
 * @returns {import('express').Response}
 */
export function error(
  res,
  message = 'Something went wrong',
  status = 400,
  code = null,
  details = null,
  options = {}
) {
  const req = res.req;
  const requestId = requestIdFor(req);
  const durationMs = elapsedMs(req);

  setStandardHeaders(res, requestId, durationMs);

  // Legacy support: details-as-string → { field: '...' }
  let detailsObj = null;
  if (typeof details === 'string') {
    detailsObj = { field: details };
  } else if (details && typeof details === 'object') {
    detailsObj = details;
  }

  // Add retry hint header if provided
  if (options.retryAfterSeconds != null) {
    try {
      res.setHeader('Retry-After', String(Math.max(0, Math.round(options.retryAfterSeconds))));
    } catch {}
  }

  const body = {
    success: false,
    message,
    error: {
      code: code || httpCodeToName(status),
      status,
      requestId,
      timestamp: new Date().toISOString(),
      durationMs,
      ...(detailsObj ? { details: toJSONSafe(detailsObj) } : {}),
      ...(options.retryable != null ? { retryable: !!options.retryable } : {}),
      ...(options.retryAfterSeconds != null ? { retryAfterSeconds: options.retryAfterSeconds } : {}),
      ...(options.docUrl ? { docUrl: options.docUrl } : {}),
      ...(options.supportId ? { supportId: options.supportId } : {}),
    },
  };

  // Structured log for 5xx and 4xx
  if (status >= 500) {
    _logger.error(`[${requestId}] ${status} ${code || ''} ${message}`, detailsObj || '');
  } else if (status >= 400) {
    _logger.warn(`[${requestId}] ${status} ${code || ''} ${message}`, detailsObj || '');
  }

  return res.status(status).json(body);
}

/**
 * 401 Unauthorized — missing/invalid auth.
 * @param {import('express').Response} res
 * @param {string} [message='Authentication required']
 * @param {string} [code='UNAUTHORIZED']
 */
export function unauthorized(res, message = 'Authentication required', code = 'UNAUTHORIZED') {
  return error(res, message, 401, code);
}

/**
 * 403 Forbidden — authenticated but lacking permission.
 * @param {import('express').Response} res
 * @param {string} [message='You do not have permission']
 * @param {string} [code='FORBIDDEN']
 */
export function forbidden(res, message = 'You do not have permission to do this', code = 'FORBIDDEN') {
  return error(res, message, 403, code);
}

/**
 * 404 Not Found.
 * @param {import('express').Response} res
 * @param {string} [message='Resource not found']
 * @param {string} [code='NOT_FOUND']
 */
export function notFound(res, message = 'Resource not found', code = 'NOT_FOUND') {
  return error(res, message, 404, code);
}

/**
 * 409 Conflict — duplicate, wrong state.
 * @param {import('express').Response} res
 * @param {string} [message='Conflict']
 * @param {string} [code='CONFLICT']
 * @param {object|string} [details]
 */
export function conflict(res, message = 'Conflict', code = 'CONFLICT', details = null) {
  return error(res, message, 409, code, details);
}

/**
 * 422 Unprocessable Entity — validation failure.
 * Best for field-level errors.
 *
 * Example:
 *   validationError(res, 'Please fix the highlighted fields', {
 *     email: 'Email already registered',
 *     phone: 'Must be 11 digits',
 *   });
 *
 * @param {import('express').Response} res
 * @param {string} [message='Validation failed']
 * @param {object} [fields]              - { field: 'reason' }
 * @param {string} [code='VALIDATION_ERROR']
 */
export function validationError(res, message = 'Validation failed', fields = {}, code = 'VALIDATION_ERROR') {
  const details = Object.entries(fields).map(([field, reason]) => ({
    field,
    message: typeof reason === 'string' ? reason : String(reason),
  }));
  return error(res, message, 422, code, { fields: details });
}

/**
 * 429 Too Many Requests.
 * @param {import('express').Response} res
 * @param {string} [message='Too many requests']
 * @param {number} [retryAfterSeconds=60]
 */
export function tooManyRequests(res, message = 'Too many requests. Please slow down.', retryAfterSeconds = 60) {
  return error(res, message, 429, 'RATE_LIMITED', { retryAfterSeconds }, { retryAfterSeconds });
}

/**
 * 500 Internal Server Error.
 * In production, hides stack traces and internal messages.
 * @param {import('express').Response} res
 * @param {string} [message='Something went wrong on our side']
 * @param {object} [options]
 */
export function serverError(res, message = 'Something went wrong on our side', options = {}) {
  const isProd = process.env.NODE_ENV === 'production';
  const safeMessage = isProd ? 'Something went wrong on our side' : message;
  return error(res, safeMessage, 500, 'INTERNAL_ERROR', null, {
    retryable: true,
    ...options,
  });
}

/**
 * 503 Service Unavailable — e.g. DataShop API is down.
 * @param {import('express').Response} res
 * @param {string} [message='Service temporarily unavailable']
 * @param {number} [retryAfterSeconds=30]
 */
export function serviceUnavailable(res, message = 'Service temporarily unavailable', retryAfterSeconds = 30) {
  return error(res, message, 503, 'SERVICE_UNAVAILABLE', null, {
    retryable: true,
    retryAfterSeconds,
  });
}

/* ──────────────────────────────────────────────────────────
   DOMAIN-SPECIFIC HELPERS (Albarka Data)
   ────────────────────────────────────────────────────────── */

/**
 * Insufficient wallet balance — the most common business error.
 * Includes the actual shortfall so the UI can show a precise message.
 *
 * @param {import('express').Response} res
 * @param {{ balance: number, amount: number, currency?: string }} info
 * @returns {import('express').Response}
 */
export function insufficientBalance(res, { balance, amount, currency = 'NGN' } = {}) {
  const shortfall = Math.max(0, Number(amount || 0) - Number(balance || 0));
  return error(
    res,
    'Insufficient wallet balance',
    402, // 402 Payment Required — semantically correct
    'INSUFFICIENT_BALANCE',
    {
      balance: Number(balance || 0),
      amount: Number(amount || 0),
      shortfall,
      currency,
      action: 'fund_wallet',
      fundUrl: '/fund-wallet.html',
    },
    { retryable: false }
  );
}

/**
 * Network mismatch — phone prefix doesn't match the selected provider.
 *
 * @param {import('express').Response} res
 * @param {{ phone: string, expected: string, detected?: string|null }} info
 */
export function networkMismatch(res, { phone, expected, detected = null } = {}) {
  return error(
    res,
    `This number doesn't match ${String(expected || '').toUpperCase()}`,
    422,
    'NETWORK_MISMATCH',
    {
      phone,
      expected,
      detected,
      hint: detected
        ? `This looks like a ${String(detected).toUpperCase()} number. Switch the network or change the phone.`
        : 'Please double-check the phone number.',
    }
  );
}

/**
 * Provider-side failure (DataShop rejected the order).
 *
 * @param {import('express').Response} res
 * @param {string} [message]
 * @param {object} [details]
 */
export function providerError(res, message = 'Provider rejected the request', details = {}) {
  return error(res, message, 502, 'PROVIDER_ERROR', details, { retryable: true });
}

/**
 * Ambiguous purchase result — sent 200, but signals to the client that
 * it should poll `/data/status` until final.
 *
 * @param {import('express').Response} res
 * @param {object} data
 * @param {string} [message='Purchase submitted — confirming with provider']
 */
export function ambiguousPurchase(res, data = {}, message = 'Purchase submitted — confirming with provider') {
  return success(res, { ...data, ambiguous: true }, message, 202, {
    meta: { poll: true, pollAfterMs: 2500 },
  });
}

/* ──────────────────────────────────────────────────────────
   HTTP STATUS NAME MAP
   ────────────────────────────────────────────────────────── */

function httpCodeToName(status) {
  return {
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    402: 'PAYMENT_REQUIRED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    405: 'METHOD_NOT_ALLOWED',
    409: 'CONFLICT',
    410: 'GONE',
    413: 'PAYLOAD_TOO_LARGE',
    415: 'UNSUPPORTED_MEDIA_TYPE',
    422: 'UNPROCESSABLE_ENTITY',
    429: 'RATE_LIMITED',
    500: 'INTERNAL_ERROR',
    501: 'NOT_IMPLEMENTED',
    502: 'BAD_GATEWAY',
    503: 'SERVICE_UNAVAILABLE',
    504: 'GATEWAY_TIMEOUT',
  }[status] || `HTTP_${status}`;
}