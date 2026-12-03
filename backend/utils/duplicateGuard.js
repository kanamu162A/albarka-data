// utils/duplicateGuard.js
// ============================================================
// Albarka — Duplicate-Purchase Guard (shared across all services)
// ------------------------------------------------------------
// Blocks a repeat purchase of the SAME brand + SAME number + SAME amount
// within a configurable window (MIN 1s – MAX 5min), regardless of
// whether the previous transaction is PENDING, PROCESSING, or SUCCESS.
//
// Services covered: DATA · AIRTIME · ELECTRICITY
// Safety: guard failures NEVER block a real purchase — they only log.
// ============================================================

import { query } from '../config/database.js';

/* ============================================================
   Config — window bounds & per-service defaults
   ============================================================ */
export const MIN_WINDOW_MS = 1_000;        // 1 second
export const MAX_WINDOW_MS = 5 * 60_000;   // 5 minutes
export const DEFAULT_WINDOW_MS = 60_000;   // 60 seconds

/* Per-service defaults (all within 1s – 5min) */
export const DUPLICATE_WINDOWS = {
  DATA:        60_000,   // 1 min
  AIRTIME:     45_000,   // 45 s
  ELECTRICITY: 120_000,  // 2 min
};

/* Clamp any incoming window to [MIN, MAX] */
function clampWindow(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return DEFAULT_WINDOW_MS;
  return Math.min(MAX_WINDOW_MS, Math.max(MIN_WINDOW_MS, Math.floor(n)));
}

/* Statuses that count as "already purchased" (block the new one) */
const BLOCKING_STATUSES = ['PENDING', 'PROCESSING', 'SUCCESS'];

/* ============================================================
   Service-specific matchers
   ============================================================ */
const MATCHERS = {
  /* ---------- DATA ---------- */
  DATA: {
    service: 'DATA',
    fromRequest(body = {}) {
      return {
        brand:  body.plan_id || body.product_name || null,
        number: body.phone   || null,
        amount: Number(body.amount) || 0,
      };
    },
    whereSql: `
      COALESCE(metadata->>'plan_id', metadata->>'product_name', '') = $3
      AND COALESCE(metadata->>'phone', '') = $4
      AND amount = $5
    `,
    label: 'plan',
    numberLabel: 'phone number',
  },

  /* ---------- AIRTIME ---------- */
  AIRTIME: {
    service: 'AIRTIME',
    fromRequest(body = {}) {
      const net = String(body.network || '').toLowerCase() || null;
      return {
        brand:  net,
        number: body.phone || null,
        amount: Number(body.amount) || 0,
      };
    },
    whereSql: `
      COALESCE(metadata->>'network', '') = $3
      AND COALESCE(metadata->>'phone', '') = $4
      AND amount = $5
    `,
    label: 'network',
    numberLabel: 'phone number',
  },

  /* ---------- ELECTRICITY ---------- */
  ELECTRICITY: {
    service: 'ELECTRICITY',
    fromRequest(body = {}) {
      return {
        brand:  body.product_name || null,
        number: body.meter_number || null,
        amount: Number(body.amount) || 0,
      };
    },
    whereSql: `
      COALESCE(metadata->>'product_name', metadata->>'disco', '') = $3
      AND COALESCE(metadata->>'meter_number', '') = $4
      AND amount = $5
    `,
    label: 'disco',
    numberLabel: 'meter number',
  },
};

/* ============================================================
   Core: find the most recent matching transaction within the window
   ============================================================ */
async function findRecentDuplicate({ userId, service, brand, number, amount, windowMs }) {
  const matcher = MATCHERS[service];
  if (!matcher) return null;
  if (!brand || !number) return null;

  const window = clampWindow(windowMs);

  const sql = `
    SELECT id, reference, status, created_at, metadata, amount
      FROM transactions
     WHERE user_id    = $1
       AND service    = $2
       AND type       = 'VTU'
       AND status     = ANY($6::text[])
       AND created_at >= NOW() - ($7::int * INTERVAL '1 millisecond')
       AND ${matcher.whereSql}
     ORDER BY created_at DESC
     LIMIT 1
  `;

  try {
    const { rows } = await query(sql, [
      userId,
      matcher.service,
      String(brand),
      String(number),
      Number(amount) || 0,
      BLOCKING_STATUSES,
      window,
    ]);
    return rows[0] || null;
  } catch (err) {
    console.warn(`[duplicateGuard] ${service} check failed:`, err.message);
    return null;
  }
}

/* ============================================================
   Public API
   ------------------------------------------------------------
   checkDuplicate({
     userId,
     service,              // 'DATA' | 'AIRTIME' | 'ELECTRICITY'
     body: req.body,
     windowMs,             // optional — clamped to [1000, 300000]
   })
   → { duplicate: false }
   → { duplicate: true, payload: {...409 body...} }
   ============================================================ */
export async function checkDuplicate({ userId, service, body = {}, windowMs }) {
  const matcher = MATCHERS[service];
  if (!matcher) return { duplicate: false };

  const { brand, number, amount } = matcher.fromRequest(body);

  const row = await findRecentDuplicate({
    userId,
    service,
    brand,
    number,
    amount,
    windowMs: windowMs ?? DUPLICATE_WINDOWS[service] ?? DEFAULT_WINDOW_MS,
  });

  if (!row) return { duplicate: false };

  const secondsAgo = Math.max(
    0,
    Math.floor((Date.now() - new Date(row.created_at).getTime()) / 1000)
  );

  const prevStatus    = String(row.status || '').toUpperCase();
  const isDelivered   = prevStatus === 'SUCCESS';
  const statusWord    =
    prevStatus === 'SUCCESS'    ? 'successful' :
    prevStatus === 'PROCESSING' ? 'processing' :
    prevStatus === 'PENDING'    ? 'pending'    :
    prevStatus.toLowerCase();

  const message = isDelivered
    ? `This exact purchase was already completed successfully ` +
      `${secondsAgo}s ago (ref: ${row.reference}). ` +
      `Please check your transaction history before buying again — ` +
      `a second purchase would charge you twice.`
    : `We already have a ${statusWord} purchase for this same ` +
      `${matcher.label} and ${matcher.numberLabel} ${secondsAgo}s ago ` +
      `(ref: ${row.reference}). Please wait for it to finish before trying again.`;

  return {
    duplicate: true,
    payload: {
      success: false,
      code: 'DUPLICATE_PURCHASE',
      message,
      data: {
        service:           matcher.service,
        reference:         row.reference,
        existing_status:   prevStatus,
        already_delivered: isDelivered,
        created_at:        row.created_at,
        seconds_ago:       secondsAgo,
      },
    },
  };
}