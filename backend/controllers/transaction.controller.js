// controllers/transaction.controller.js
// ============================================================
// ALBARKA — Transaction Controller (read + webhook layer)
// ------------------------------------------------------------
//   Master-class rewrite. Guarantees:
//     • Every user-scoped handler resolves identity through ONE
//       canonical resolver (no more req.user.id drift).
//     • Explicit 401 on missing identity — never silent scoping.
//     • Pagination is clamped and bounded on BOTH user & admin.
//     • Webhook is idempotent, transition-guarded, and
//       signature-verified with timing-safe comparison.
//     • Refund is guarded by a ledger NOT EXISTS (belt + braces).
//     • Every response shape is stable and documented inline.
// ============================================================
import crypto from 'crypto';
import { query } from '../config/database.js';
import Transaction from '../models/transaction.model.js';

/* ============================================================
   ⭐ Canonical identity resolver — the ONLY way to read a user id
   ============================================================ */
function resolveUserId(req) {
  return req.user?._id || req.user?.id || req.user?.userId || null;
}

/* ⭐ Canonical pagination clamp — one source of truth */
function clampPagination(rawLimit, rawOffset, { def = 20, max = 50 } = {}) {
  const limit  = Math.min(Math.max(Number(rawLimit)  || def, 1), max);
  const offset = Math.max(Number(rawOffset) || 0, 0);
  return { limit, offset };
}

/* ⭐ Stable meta block so the frontend never guesses hasMore */
function buildMeta({ total, limit, offset, returned }) {
  return {
    total,
    limit,
    offset,
    hasMore: total != null
      ? offset + returned < total
      : returned === limit,
  };
}

/* ============================================================
   USER — GET /transactions
   ------------------------------------------------------------
   200 { success: true, data: { transactions, total, limit, offset },
         meta: { total, limit, offset, hasMore } }
   401 { success: false, message: 'Unauthorized' }
   500 { success: false, message: 'Could not fetch transactions.' }
   ============================================================ */
export async function getMyTransactions(req, res) {
  try {
    const userId = resolveUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const { limit, offset } = clampPagination(req.query.limit, req.query.offset, {
      def: 20,
      max: 50,
    });

    const includeTotal =
      req.query.include_total === '1' || req.query.include_total === 'true';

    const filters = {
      userId,
      limit,
      offset,
      service: req.query.service ? String(req.query.service).trim() : null,
      status:  req.query.status  ? String(req.query.status).trim()  : null,
      from:    req.query.from    || null,
      to:      req.query.to      || null,
      search:  String(req.query.search || '').trim(),
    };

    const transactions = await Transaction.listForUser(filters);
    const total = includeTotal ? await Transaction.countForUser(filters) : null;

    return res.json({
      success: true,
      data: { transactions, total, limit, offset },
      meta: buildMeta({ total, limit, offset, returned: transactions.length }),
    });
  } catch (err) {
    console.error('[transaction.getMyTransactions]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch transactions.' });
  }
}

/* ============================================================
   USER — GET /transactions/:id
   ------------------------------------------------------------
   200 { success: true, data: { transaction } }
   401 { success: false, message: 'Unauthorized' }
   404 { success: false, message: 'Transaction not found' }
   ============================================================ */
export async function getMyTransaction(req, res) {
  try {
    const userId = resolveUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const tx = await Transaction.findById(req.params.id, userId);
    if (!tx) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }
    return res.json({ success: true, data: { transaction: tx } });
  } catch (err) {
    console.error('[transaction.getMyTransaction]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch transaction.' });
  }
}

/* ============================================================
   USER — GET /transactions/recent-recipients
   ------------------------------------------------------------
   200 { success: true, data: { recipients: [{ phone, network, last_used }] } }
   ============================================================ */
export async function getRecentRecipients(req, res) {
  try {
    const userId = resolveUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const { rows } = await query(
      `SELECT DISTINCT ON (metadata->>'phone')
              metadata->>'phone'                       AS phone,
              COALESCE(metadata->>'network', '')       AS network,
              COALESCE(metadata->>'network_name', '')  AS network_name,
              created_at
         FROM transactions
        WHERE user_id = $1
          AND type = 'VTU'
          AND metadata->>'phone' IS NOT NULL
        ORDER BY metadata->>'phone', created_at DESC
        LIMIT 20`,
      [userId]
    );

    const sorted = rows
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 8);

    return res.json({
      success: true,
      data: {
        recipients: sorted.map((r) => ({
          phone:     r.phone,
          network:   r.network,
          network_name: r.network_name, // ⭐ pass through, frontend may need it
          last_used: r.created_at,
        })),
      },
    });
  } catch (err) {
    console.error('[transaction.getRecentRecipients]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch recipients.' });
  }
}

/* ============================================================
   ADMIN — GET /admin/transactions
   ------------------------------------------------------------
   ⭐ HARD CAP — default 20, max 30 (egress-friendly)
   ============================================================ */
export async function adminList(req, res) {
  try {
    const { limit, offset } = clampPagination(req.query.limit, req.query.offset, {
      def: 20,
      max: 30,
    });

    const includeTotal =
      req.query.include_total === '1' || req.query.include_total === 'true';

    const filters = {
      limit,
      offset,
      search:  String(req.query.search || '').trim(),
      service: req.query.service ? String(req.query.service).trim() : null,
      status:  req.query.status  ? String(req.query.status).trim()  : null,
      from:    req.query.from    || null,
      to:      req.query.to      || null,
      userId:  req.query.userId  || null,
    };

    const transactions = await Transaction.listForAdmin(filters);
    const total = includeTotal ? await Transaction.countForAdmin(filters) : null;

    return res.json({
      success: true,
      data: { transactions, total, limit, offset },
      meta: buildMeta({ total, limit, offset, returned: transactions.length }),
    });
  } catch (err) {
    console.error('[transaction.adminList]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch transactions.' });
  }
}

/* ============================================================
   ADMIN — GET /admin/transactions/:id
   ============================================================ */
export async function adminGet(req, res) {
  try {
    const tx = await Transaction.findById(req.params.id);
    if (!tx) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }
    return res.json({ success: true, data: { transaction: tx } });
  } catch (err) {
    console.error('[transaction.adminGet]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch transaction.' });
  }
}

/* ============================================================
   ADMIN — GET /admin/transactions/stats
   ============================================================ */
export async function adminStats(req, res) {
  try {
    const stats = await Transaction.stats({
      from: req.query.from || null,
      to:   req.query.to   || null,
    });
    return res.json({ success: true, data: stats });
  } catch (err) {
    console.error('[transaction.adminStats]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch stats.' });
  }
}

/* ============================================================
   WEBHOOK — POST /webhooks/transactions
   ------------------------------------------------------------
   Contract:
     • 401  invalid / missing signature
     • 200  { success: true, message: 'Ignored (no reference or status)' }
     • 200  { success: true, message: 'No status change, ignored' }
     • 200  { success: true, received: true }
     • 500  internal error
   Idempotency:
     • UPDATE only fires on a real transition
       (status IS DISTINCT FROM $1) → replays are no-ops.
     • Refund is doubly guarded by wallet_ledger NOT EXISTS.
   ============================================================ */
const WEBHOOK_SECRET = process.env.TRANSACTION_WEBHOOK_SECRET;

function verifyWebhookSignature(req) {
  if (!WEBHOOK_SECRET) {
    if (process.env.NODE_ENV === 'production') return false;
    console.warn('[webhook] TRANSACTION_WEBHOOK_SECRET not set; skipping signature check (dev only)');
    return true;
  }

  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const signature =
    req.get('x-paystack-signature') ||
    req.get('x-webhook-signature') ||
    req.get('verif-hash') ||
    '';

  if (!signature) return false;

  const expected = crypto
    .createHmac('sha512', WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');

  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ⭐ Stricter matcher — exact tokens only.
   Prevents "unsuccessful" → success and "not_failed" → failed. */
function pickWebhookStatus(payload) {
  const raw =
    payload.status ||
    payload.event ||
    payload.data?.status ||
    payload.transaction?.status ||
    '';
  const s = String(raw).toLowerCase().trim();

  const SUCCESS = new Set(['success', 'successful', 'completed', 'complete', 'delivered', 'charge.success']);
  const FAILED  = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'reversed', 'declined']);
  const PENDING = new Set(['pending', 'processing', 'initiated', 'queued']);

  if (SUCCESS.has(s)) return 'success';
  if (FAILED.has(s))  return 'failed';
  if (PENDING.has(s)) return 'pending';
  return null;
}

function pickWebhookReference(payload) {
  return (
    payload.reference ||
    payload.tx_ref ||
    payload.transaction_reference ||
    payload.transactionReference ||
    payload.data?.reference ||
    payload.data?.tx_ref ||
    payload.data?.transactionReference ||
    payload.transaction?.reference ||
    null
  );
}

export async function transactionWebhook(req, res) {
  try {
    if (!verifyWebhookSignature(req)) {
      return res.status(401).json({ success: false, message: 'Invalid webhook signature' });
    }

    const payload   = req.body || {};
    const reference = pickWebhookReference(payload);
    const status    = pickWebhookStatus(payload);

    if (!reference || !status) {
      return res.status(200).json({ success: true, message: 'Ignored (no reference or status)' });
    }

    /* ⭐ Transition-guarded UPDATE — the single most important line
       for idempotency. A replayed webhook returns rowCount = 0. */
    const { rows, rowCount } = await query(
      `UPDATE transactions
          SET status     = $1,
              metadata   = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
              updated_at = NOW()
        WHERE (reference = $3 OR metadata->>'provider_reference' = $3)
          AND status IS DISTINCT FROM $1
        RETURNING id, user_id, status, amount, type`,
      [
        status,
        JSON.stringify({ webhook: payload, webhook_at: new Date().toISOString() }),
        reference,
      ]
    );

    if (rowCount === 0) {
      console.warn('[webhook] no transition for reference:', reference, '→', status);
      return res.status(200).json({ success: true, message: 'No status change, ignored' });
    }

    const tx = rows[0];
    console.log(`[webhook] tx=${tx.id} ref=${reference} status=${status}`);

    if (status === 'failed') {
      try {
        await query(
          `UPDATE wallets
              SET balance = balance + $1,
                  version = version + 1,
                  updated_at = NOW()
            WHERE user_id = $2
              AND NOT EXISTS (
                SELECT 1 FROM wallet_ledger
                 WHERE transaction_id = $3
                   AND type = 'refund'
              )`,
          [tx.amount, tx.user_id, tx.id]
        );

        await query(
          `INSERT INTO wallet_ledger
             (wallet_id, user_id, transaction_id, type, amount, balance_after, status, description)
           SELECT w.id, $1, $2, 'refund', $3, w.balance, 'successful', $4
             FROM wallets w
            WHERE w.user_id = $1
              AND NOT EXISTS (
                SELECT 1 FROM wallet_ledger
                 WHERE transaction_id = $2
                   AND type = 'refund'
              )`,
          [tx.user_id, tx.id, tx.amount, `Auto refund for failed tx ${reference}`]
        );

        console.log(`[webhook] refunded ₦${tx.amount} to user ${tx.user_id}`);
      } catch (refundErr) {
        console.error('[webhook] refund failed:', refundErr.message);
      }
    }

    return res.status(200).json({ success: true, received: true });
  } catch (err) {
    console.error('[transaction.transactionWebhook]', err);
    return res.status(500).json({ success: false, message: 'Webhook failed' });
  }
}