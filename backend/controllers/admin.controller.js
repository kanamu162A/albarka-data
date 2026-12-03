// controllers/admin.controller.js
// ============================================================
// ALBARKA — Admin Controller (v4 — master class)
// ============================================================
// All endpoints return a consistent envelope:
//   { success, message, data, meta: { requestId, timestamp, durationMs } }
//
// ⭐ v4 changes:
//   - manualFund / manualDebit now REQUIRE a globally-unique
//     `reference` (admin adjustment reason / bank ref) BEFORE
//     any wallet movement.
//   - assertUniqueAdminReference() checks money_audit_log and
//     transactions.metadata->>'admin_reference'.
//   - DB unique-constraint (23505) is translated to the same
//     409 DUPLICATE_REFERENCE shape (race-proof).
// ============================================================

import User from '../models/user.model.js';
import { query } from '../config/database.js';
import * as adminService from '../services/admin.service.js';
import { archiveAndTrimTransactions } from '../jobs/daily-transaction-archive.job.js';
import { adminEventBus } from '../events/adminEventBus.js';

/* ════════════════════════════════════════════════════════════
   CONSTANTS & HELPERS
   ════════════════════════════════════════════════════════════ */

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;
const MAX_ARCHIVE_LIMIT = 50;

/** Send a consistent success envelope. */
function ok(res, data, message = 'OK', status = 200, meta = {}) {
  return res.status(status).json({
    success: true,
    message,
    data,
    meta: {
      requestId: res.req?.id || null,
      timestamp: new Date().toISOString(),
      ...meta,
    },
  });
}

/** Send a consistent error envelope. */
function fail(res, message, status = 400, code = null, details = null) {
  const payload = {
    success: false,
    message,
    error: { code: code || `HTTP_${status}`, status },
  };
  if (details) payload.error.details = details;
  return res.status(status).json(payload);
}

/** Parse pagination query with hard caps. */
function paging(req) {
  const rawLimit = parseInt(req.query.limit, 10);
  const rawOffset = parseInt(req.query.offset, 10);
  return {
    limit: Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : DEFAULT_LIMIT, 1), MAX_LIMIT),
    offset: Math.max(Number.isFinite(rawOffset) ? rawOffset : 0, 0),
    includeTotal:
      req.query.include_total === '1' ||
      req.query.include_total === 'true' ||
      req.query.include_total === 'yes',
  };
}

/** Convert numeric DB strings to numbers (Postgres NUMERIC comes back as string). */
function numericize(row, keys = []) {
  const out = { ...row };
  for (const k of keys) {
    if (out[k] != null && out[k] !== '') out[k] = Number(out[k]);
  }
  return out;
}

/** Safe arithmetic — returns 0 instead of NaN. */
function n(v) {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

/** Round to 2dp for money. */
function money(v) {
  return Math.round(n(v) * 100) / 100;
}

/** Percent change between two numbers; returns null if base is 0. */
function pctChange(current, previous) {
  if (!previous || previous === 0) return current === 0 ? 0 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Calculate period boundaries. */
function daysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

function todayStart() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function startOfWeek() {
  const d = new Date();
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1); // Monday
  d.setDate(diff);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/* ════════════════════════════════════════════════════════════
   ⭐ UNIQUE ADMIN REFERENCE GUARD
   The admin-supplied adjustment reason / transaction reference
   must be globally unique. Checked against:
     • money_audit_log.reference
     • transactions.metadata->>'admin_reference'
   Returns { ok: true } or { ok: false, code, message, existing }
   ════════════════════════════════════════════════════════════ */
async function assertUniqueAdminReference({ reference, kind }) {
  const ref = String(reference || '').trim();

  if (!ref) {
    return { ok: false, code: 'MISSING_REFERENCE', message: 'Reference / reason is required' };
  }
  if (ref.length < 4) {
    return { ok: false, code: 'REFERENCE_TOO_SHORT', message: 'Reference must be at least 4 characters' };
  }

  let auditRows = [];
  try {
    ({ rows: auditRows } = await query(
      `SELECT id, event_type, reference, created_at
         FROM money_audit_log
        WHERE UPPER(reference) = UPPER($1)
        LIMIT 1`,
      [ref]
    ));
  } catch (e) {
    // table or column not created yet: the transactions check below still applies
    if (e.code !== '42P01' && e.code !== '42703') throw e;
    console.warn('[admin] money_audit_log check skipped:', e.message);
  }
  if (auditRows[0]) {
    return {
      ok: false,
      code: 'DUPLICATE_REFERENCE',
      message: 'This reference has already been used',
      existing: {
        source: 'money_audit_log',
        event_type: auditRows[0].event_type,
        reference: auditRows[0].reference,
        used_at: auditRows[0].created_at,
      },
    };
  }

  const { rows: txRows } = await query(
    `SELECT id, reference, created_at, status
       FROM transactions
      WHERE UPPER(metadata->>'admin_reference') = UPPER($1)
      LIMIT 1`,
    [ref]
  );
  if (txRows[0]) {
    return {
      ok: false,
      code: 'DUPLICATE_REFERENCE',
      message: 'This reference has already been used',
      existing: {
        source: 'transactions',
        reference: txRows[0].reference,
        status: txRows[0].status,
        used_at: txRows[0].created_at,
      },
    };
  }

  return { ok: true };
}

/* ════════════════════════════════════════════════════════════
   USERS
   ════════════════════════════════════════════════════════════ */

/**
 * GET /api/v1/admin/users
 * Query: limit, offset, search, role, status, sort, include_total
 */
export async function getUsers(req, res) {
  try {
    const { limit, offset, includeTotal } = paging(req);
    const search = String(req.query.search || '').trim();
    const role = req.query.role ? String(req.query.role).trim().toLowerCase() : null;
    const status = req.query.status ? String(req.query.status).trim().toLowerCase() : null;
    const sort = String(req.query.sort || 'created_at:desc').toLowerCase();

    const users = await User.listForAdmin({ limit, offset, search, role, status, sort });

    let total = null;
    if (includeTotal) {
      total = await User.countForAdmin({ search, role, status });
    }

    return ok(
      res,
      {
        users: users.map((u) =>
          numericize(u, ['balance', 'held_balance', 'total_spent', 'total_funded'])
        ),
        limit,
        offset,
      },
      'Users fetched',
      200,
      {
        total,
        hasMore: total != null ? offset + users.length < total : users.length === limit,
      }
    );
  } catch (err) {
    console.error('[admin] getUsers:', err);
    return fail(res, 'Could not fetch users.', 500, 'USERS_FETCH_FAILED');
  }
}

/**
 * GET /api/v1/admin/users/:id
 * Returns the full user profile + wallet + recent activity.
 */
export async function getUser(req, res) {
  try {
    const result = await User.getDetails(req.params.id);
    if (!result) return fail(res, 'User not found', 404, 'USER_NOT_FOUND');
    return ok(res, result, 'User fetched');
  } catch (err) {
    console.error('[admin] getUser:', err);
    return fail(res, 'Could not fetch user.', 500, 'USER_FETCH_FAILED');
  }
}

/**
 * PATCH /api/v1/admin/users/:id/role
 */
export async function updateUserRole(req, res) {
  try {
    const role = String(req.body?.role || '').trim().toLowerCase();
    const allowed = ['user', 'admin', 'super_admin', 'owner'];
    if (!allowed.includes(role)) {
      return fail(res, `Role must be one of: ${allowed.join(', ')}`, 422, 'INVALID_ROLE', {
        allowed,
      });
    }
    // Only an owner may change roles
    const adminId = req.user?._id || req.user?.id || req.user?.userId;
    const { rows: me } = await query('SELECT role FROM users WHERE id = $1', [adminId]);
    if (me[0]?.role !== 'owner') {
      return fail(res, 'Only the owner can change roles.', 403, 'OWNER_ONLY');
    }
    const updated = await User.updateRole(req.params.id, role);
    if (!updated) return fail(res, 'User not found', 404, 'USER_NOT_FOUND');
    return ok(res, { user: updated }, `Role updated to ${role}`);
  } catch (err) {
    console.error('[admin] updateUserRole:', err);
    return fail(res, 'Could not update role.', 500, 'ROLE_UPDATE_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   TRANSACTIONS
   ════════════════════════════════════════════════════════════ */

/**
 * GET /api/v1/admin/transactions
 * Query: limit, offset, search, service, status, from, to, userId, sort, include_total
 */
export async function getTransactions(req, res) {
  try {
    const { limit, offset, includeTotal } = paging(req);
    const search = String(req.query.search || '').trim();
    const service = req.query.service ? String(req.query.service).trim().toLowerCase() : null;
    const status = req.query.status ? String(req.query.status).trim().toLowerCase() : null;
    const from = req.query.from || null;
    const to = req.query.to || null;
    const userId = req.query.userId || null;
    const sort = String(req.query.sort || 'created_at:desc').toLowerCase();

    // Only allow whitelisted sort columns
    const SORTABLE = {
      created_at: 't.created_at',
      amount: 't.amount',
      profit: 't.profit',
      status: 't.status',
    };
    const [sortCol, sortDir] = sort.split(':');
    const orderBy = `${SORTABLE[sortCol] || 't.created_at'} ${sortDir === 'asc' ? 'ASC' : 'DESC'}`;

    const params = [];
    const where = [];

    if (userId) {
      params.push(userId);
      where.push(`t.user_id = $${params.length}::int`);
    }
    if (service) {
      params.push(service);
      where.push(
        `(LOWER(COALESCE(t.service, '')) = $${params.length} OR LOWER(COALESCE(t.type, '')) = $${params.length})`
      );
    }
    if (status) {
      params.push(status);
      where.push(`LOWER(t.status) = $${params.length}`);
    }
    if (from) {
      params.push(from);
      where.push(`t.created_at >= $${params.length}::timestamptz`);
    }
    if (to) {
      params.push(to);
      where.push(`t.created_at <= $${params.length}::timestamptz`);
    }
    if (search) {
      params.push(`%${search}%`);
      where.push(`(
        t.reference ILIKE $${params.length}
        OR t.provider_reference ILIKE $${params.length}
        OR t.description ILIKE $${params.length}
        OR t.metadata->>'phone' ILIKE $${params.length}
        OR t.metadata->>'product_name' ILIKE $${params.length}
      )`);
    }

    params.push(limit, offset);
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const { rows } = await query(
      `SELECT
         t.id, t.user_id, t.reference, t.type, t.service, t.direction,
         t.amount, t.final_amount, t.cost_price, t.profit, t.discount,
         t.status, t.provider_reference, t.provider_ref,
         t.network, t.metadata, t.description, t.remark,
         t.balance_before, t.balance_after,
         t.created_at, t.updated_at,
         u.name  AS user_name,
         u.email AS user_email,
         u.phone AS user_phone
       FROM transactions t
       LEFT JOIN users u ON u.id = t.user_id
       ${whereSql}
       ORDER BY ${orderBy}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    let total = null;
    if (includeTotal) {
      const { rows: cnt } = await query(
        `SELECT COUNT(*)::int AS total FROM transactions t ${whereSql}`,
        params.slice(0, params.length - 2)
      );
      total = cnt[0]?.total || 0;
    }

    return ok(
      res,
      {
        transactions: rows.map((r) =>
          numericize(r, [
            'amount',
            'final_amount',
            'cost_price',
            'profit',
            'discount',
            'balance_before',
            'balance_after',
          ])
        ),
        limit,
        offset,
      },
      'Transactions fetched',
      200,
      {
        total,
        hasMore: total != null ? offset + rows.length < total : rows.length === limit,
      }
    );
  } catch (err) {
    console.error('[admin] getTransactions:', err);
    return fail(res, 'Could not fetch transactions.', 500, 'TX_FETCH_FAILED');
  }
}

/**
 * GET /api/v1/admin/transaction/:id
 */
export async function getTransaction(req, res) {
  try {
    const { rows } = await query(
      `SELECT t.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
         FROM transactions t
         LEFT JOIN users u ON u.id = t.user_id
        WHERE t.id = $1 LIMIT 1`,
      [req.params.id]
    );
    if (!rows[0]) return fail(res, 'Transaction not found', 404, 'TX_NOT_FOUND');
    return ok(res, { transaction: rows[0] }, 'Transaction fetched');
  } catch (err) {
    console.error('[admin] getTransaction:', err);
    return fail(res, 'Could not fetch transaction.', 500, 'TX_FETCH_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   STATS — MASTER DASHBOARD
   ════════════════════════════════════════════════════════════ */

/**
 * GET /api/v1/admin/stats
 * Returns a rich, comprehensive snapshot for the admin dashboard.
 */
export async function getStats(req, res) {
  try {
    const [
      userStats,
      txStats,
      ledgerStats,
      growth,
      revenue,
      trends,
      walletHealth,
    ] = await Promise.all([
      User.adminStats(),

      query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE UPPER(status) = 'SUCCESS')::int AS successful,
          COUNT(*) FILTER (WHERE UPPER(status) = 'FAILED')::int  AS failed,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('PENDING','PROCESSING'))::int AS pending,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('REFUNDED','REVERSED'))::int AS refunded,
          COALESCE(SUM(amount) FILTER (WHERE UPPER(status) = 'SUCCESS'), 0)::numeric AS volume,
          COALESCE(SUM(profit) FILTER (WHERE UPPER(status) = 'SUCCESS'), 0)::numeric AS profit,
          COALESCE(SUM(cost_price) FILTER (WHERE UPPER(status) = 'SUCCESS'), 0)::numeric AS cost,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(service,'')) = 'airtime' OR (LOWER(COALESCE(type,'')) = 'vtu' AND COALESCE(service,'') = ''))::int AS airtime_count,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(service,'')) = 'data'    OR LOWER(COALESCE(type,'')) = 'data')::int AS data_count,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(service,'')) = 'electricity')::int AS electricity_count,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(service,'')) = 'cable' OR LOWER(COALESCE(service,'')) = 'tv')::int AS cable_count,
          COALESCE(SUM(amount) FILTER (WHERE (LOWER(COALESCE(service,'')) = 'airtime' OR (LOWER(COALESCE(type,'')) = 'vtu' AND COALESCE(service,'') = '')) AND UPPER(status) = 'SUCCESS'), 0)::numeric AS airtime_volume,
          COALESCE(SUM(amount) FILTER (WHERE (LOWER(COALESCE(service,'')) = 'data'    OR LOWER(COALESCE(type,'')) = 'data') AND UPPER(status) = 'SUCCESS'), 0)::numeric AS data_volume,
          COALESCE(SUM(amount) FILTER (WHERE LOWER(COALESCE(service,'')) = 'electricity' AND UPPER(status) = 'SUCCESS'), 0)::numeric AS electricity_volume,
          COALESCE(SUM(amount) FILTER (WHERE (LOWER(COALESCE(service,'')) = 'cable' OR LOWER(COALESCE(service,'')) = 'tv') AND UPPER(status) = 'SUCCESS'), 0)::numeric AS cable_volume
        FROM transactions
      `),

      query(`
        SELECT
          COUNT(*) FILTER (WHERE type ILIKE '%deposit%' OR type IN ('WALLET_TOPUP','TOPUP','FUNDING'))::int AS deposit_count,
          COUNT(*) FILTER (WHERE type ILIKE '%withdraw%' OR type = 'PAYOUT')::int AS withdrawal_count,
          COALESCE(SUM(amount) FILTER (WHERE type ILIKE '%deposit%' OR type IN ('WALLET_TOPUP','TOPUP','FUNDING')), 0)::numeric AS deposit_total,
          COALESCE(SUM(amount) FILTER (WHERE type ILIKE '%withdraw%' OR type = 'PAYOUT'), 0)::numeric AS withdrawal_total
        FROM wallet_ledger
      `),

      query(`
        SELECT
          COUNT(*) FILTER (WHERE created_at >= $1::timestamptz)::int AS today,
          COUNT(*) FILTER (WHERE created_at >= $2::timestamptz)::int AS last_7d,
          COUNT(*) FILTER (WHERE created_at >= $3::timestamptz)::int AS last_30d,
          COUNT(*) FILTER (WHERE created_at >= $4::timestamptz AND created_at < $2::timestamptz)::int AS prev_7d,
          COUNT(*) FILTER (WHERE created_at >= $5::timestamptz AND created_at < $3::timestamptz)::int AS prev_30d
        FROM users
      `, [todayStart(), daysAgo(7), daysAgo(30), daysAgo(14), daysAgo(60)]),

      query(`
        SELECT
          COALESCE(SUM(amount) FILTER (WHERE created_at >= $1::timestamptz AND UPPER(status)='SUCCESS'), 0)::numeric AS today,
          COALESCE(SUM(amount) FILTER (WHERE created_at >= $2::timestamptz AND UPPER(status)='SUCCESS'), 0)::numeric AS last_7d,
          COALESCE(SUM(amount) FILTER (WHERE created_at >= $3::timestamptz AND UPPER(status)='SUCCESS'), 0)::numeric AS last_30d,
          COALESCE(SUM(profit) FILTER (WHERE created_at >= $1::timestamptz AND UPPER(status)='SUCCESS'), 0)::numeric AS profit_today,
          COALESCE(SUM(profit) FILTER (WHERE created_at >= $3::timestamptz AND UPPER(status)='SUCCESS'), 0)::numeric AS profit_30d
        FROM transactions
      `, [todayStart(), daysAgo(7), daysAgo(30)]),

      query(`
        SELECT
          DATE_TRUNC('day', created_at)::date AS day,
          COUNT(*)::int AS tx_count,
          COUNT(*) FILTER (WHERE UPPER(status)='SUCCESS')::int AS success_count,
          COALESCE(SUM(amount) FILTER (WHERE UPPER(status)='SUCCESS'), 0)::numeric AS volume,
          COALESCE(SUM(profit) FILTER (WHERE UPPER(status)='SUCCESS'), 0)::numeric AS profit
        FROM transactions
        WHERE created_at >= $1::timestamptz
        GROUP BY day
        ORDER BY day ASC
      `, [daysAgo(7)]),

      query(`
        SELECT
          COUNT(*)::int AS total_wallets,
          COALESCE(SUM(balance), 0)::numeric AS total_balance,
          COALESCE(SUM(held_balance), 0)::numeric AS total_held,
          COUNT(*) FILTER (WHERE balance < 0)::int AS negative_balance_wallets
        FROM wallets
      `),
    ]);

    const tx = txStats.rows[0] || {};
    const ledger = ledgerStats.rows[0] || {};
    const growthRow = growth.rows[0] || {};
    const revRow = revenue.rows[0] || {};
    const healthRow = walletHealth.rows[0] || {};

    const decided = n(tx.successful) + n(tx.failed);
    const successRate = decided > 0 ? Math.round((n(tx.successful) / decided) * 1000) / 10 : 0;
    const volume = money(tx.volume);
    const profit = money(tx.profit);
    const cost = money(tx.cost);
    const profitMargin = volume > 0 ? Math.round((profit / volume) * 1000) / 10 : 0;
    const arpu = n(userStats.total_users) > 0 ? money(volume / n(userStats.total_users)) : 0;

    return ok(
      res,
      {
        users: {
          total: n(userStats.total_users),
          admins: n(userStats.admin_users),
          newToday: n(growthRow.today),
          newLast7d: n(growthRow.last_7d),
          newLast30d: n(growthRow.last_30d),
          growth7dPct: pctChange(n(growthRow.last_7d), n(growthRow.prev_7d)),
          growth30dPct: pctChange(n(growthRow.last_30d), n(growthRow.prev_30d)),
        },
        wallets: {
          totalWallets: n(healthRow.total_wallets),
          totalBalance: money(healthRow.total_balance),
          totalHeld: money(healthRow.total_held),
          negativeBalanceWallets: n(healthRow.negative_balance_wallets),
          totalDeposits: money(ledger.deposit_total),
          depositCount: n(ledger.deposit_count),
          totalWithdrawals: money(ledger.withdrawal_total),
          withdrawalCount: n(ledger.withdrawal_count),
          pendingWithdrawals: 0, // wire up to a pending_withdrawals table when available
        },
        transactions: {
          total: n(tx.total),
          successful: n(tx.successful),
          failed: n(tx.failed),
          pending: n(tx.pending),
          refunded: n(tx.refunded),
          successRate,
          volume,
          cost,
          profit,
          profitMargin,
          arpu,
        },
        revenue: {
          today: money(revRow.today),
          last7d: money(revRow.last_7d),
          last30d: money(revRow.last_30d),
          profitToday: money(revRow.profit_today),
          profit30d: money(revRow.profit_30d),
        },
        services: {
          airtime: { count: n(tx.airtime_count), volume: money(tx.airtime_volume) },
          data: { count: n(tx.data_count), volume: money(tx.data_volume) },
          electricity: { count: n(tx.electricity_count), volume: money(tx.electricity_volume) },
          cable: { count: n(tx.cable_count), volume: money(tx.cable_volume) },
        },
        trends: {
          last7Days: trends.rows.map((r) => ({
            date: r.day,
            txCount: n(r.tx_count),
            successCount: n(r.success_count),
            volume: money(r.volume),
            profit: money(r.profit),
          })),
        },
      },
      'Dashboard stats fetched'
    );
  } catch (err) {
    console.error('[admin] getStats:', err);
    return fail(res, 'Could not fetch stats.', 500, 'STATS_FETCH_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   DASHBOARD (composite endpoint)
   ════════════════════════════════════════════════════════════ */

/**
 * GET /api/v1/admin/dashboard
 * Composite: stats + drift + unresolved mismatches (fast, single call).
 */
export async function getDashboard(req, res) {
  try {
    const [stats, drift, mismatches] = await Promise.all([
      adminService.getDashboardStats(),
      adminService.listWalletDrift(),
      adminService.listMismatches({ resolved: false, limit: 10 }),
    ]);
    return ok(res, { stats, drift, mismatches }, 'Dashboard fetched');
  } catch (err) {
    console.error('[admin.getDashboard]', err);
    return fail(res, err.message || 'Could not fetch dashboard', 500, 'DASHBOARD_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   DATASHOP WALLET
   ════════════════════════════════════════════════════════════ */

/**
 * GET /api/v1/admin/datashop/wallet
 * Fetches live wallet balance from DataShop + local funding history.
 */
export async function getDatashopWallet(req, res) {
  try {
    let localFunded = 0, localSpent = 0, lastFundingAt = null;
    try {
      const { rows } = await query(
        `SELECT
           COALESCE(SUM(CASE WHEN UPPER(direction) = 'CREDIT' THEN amount END), 0)::numeric AS total_funded,
           COALESCE(SUM(CASE WHEN UPPER(direction) = 'DEBIT'  THEN amount END), 0)::numeric AS total_spent,
           MAX(created_at) FILTER (WHERE UPPER(direction) = 'CREDIT') AS last_funding_at
         FROM transactions
         WHERE UPPER(type) IN ('DATASHOP_FUNDING', 'DATASHOP_TOPUP')`
      );
      const r = rows[0] || {};
      localFunded = n(r.total_funded);
      localSpent = n(r.total_spent);
      lastFundingAt = r.last_funding_at || null;
    } catch (dbErr) {
      console.warn('[admin] Datashop local history query failed:', dbErr.message);
    }

    const apiKey = process.env.VTU_API_KEY || process.env.DATASHOP_API_KEY || null;
    const rawBase = (
      process.env.VTU_API_BASE ||
      process.env.DATASHOP_BASE_URL ||
      'https://app.datashop.africa'
    ).replace(/\/+$/, '');

    const hasApiSuffix = /\/api\/v\d+$/i.test(rawBase);
    const apiPath = hasApiSuffix ? rawBase.match(/\/api\/v\d+$/i)[0] : '/api/v2';
    const baseUrl = hasApiSuffix ? rawBase.replace(/\/api\/v\d+$/i, '') : rawBase;
    const endpoint = `${baseUrl}${apiPath}/account/wallet-balance`;

    let liveBalance = 0;
    let liveSource = 'local';
    let debugInfo = null;

    if (!apiKey) {
      debugInfo = { error: 'VTU_API_KEY not set' };
    } else {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10_000);

        const resp = await fetch(endpoint, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
        clearTimeout(timeout);

        const raw = await resp.text();
        let json = {};
        try { json = JSON.parse(raw); } catch (_) { json = { raw }; }

        if (resp.ok) {
          const candidate =
            json?.data?.balance ??
            json?.data?.wallet?.balance ??
            json?.data?.available_balance ??
            json?.balance ??
            json?.wallet?.balance ??
            null;

          if (candidate != null && !Number.isNaN(Number(candidate))) {
            liveBalance = Number(candidate);
            liveSource = 'datashop_api';
          } else {
            debugInfo = { endpoint, status: resp.status, body: json };
          }
        } else {
          debugInfo = { endpoint, status: resp.status, body: json };
        }
      } catch (apiErr) {
        debugInfo = { endpoint, error: apiErr.message };
      }
    }

    return ok(
      res,
      {
        balance: money(liveBalance),
        total_funded: money(localFunded),
        total_spent: money(localSpent),
        last_funding_at: lastFundingAt,
        source: liveSource,
        ...(process.env.NODE_ENV !== 'production' ? { debug: debugInfo } : {}),
      },
      'Datashop wallet fetched'
    );
  } catch (err) {
    console.error('[admin] getDatashopWallet:', err);
    return ok(
      res,
      { balance: 0, total_funded: 0, total_spent: 0, last_funding_at: null, source: 'fallback' },
      'Datashop wallet unavailable — showing fallback',
      200,
      { degraded: true }
    );
  }
}

/* ════════════════════════════════════════════════════════════
   MANUAL FUND
   Body: { user_id|email|phone, amount, reference, reason?, source? }
   ⭐ `reference` is the admin adjustment reason / bank ref and
      MUST be unique. `reason` is optional free-text description.
   ════════════════════════════════════════════════════════════ */
export async function manualFund(req, res) {
  const admin = {
    id: req.user?._id || req.user?.id || req.user?.userId,
    email: req.user?.email || null,
    name: req.user?.name || null,
  };
  if (!admin.id) return fail(res, 'Unauthorized', 401, 'UNAUTHORIZED');

  const {
    user_id, email, phone, amount,
    reference,            // ⭐ required + unique
    reason = null,        // optional description
    source = 'support',
  } = req.body || {};

  if (!user_id && !email && !phone) {
    return fail(res, 'Provide user_id, email, or phone', 400, 'MISSING_USER_REF');
  }
  if (!amount || Number(amount) <= 0) {
    return fail(res, 'amount must be > 0', 400, 'INVALID_AMOUNT');
  }

  /* ⭐ Uniqueness gate — BEFORE any wallet movement */
  let uniq;
  try {
    uniq = await assertUniqueAdminReference({ reference, kind: 'manual_fund' });
  } catch (e) {
    console.error('[admin.manualFund] uniqueness check failed:', e);
    return fail(res, `Could not verify reference uniqueness: ${e.message}`, 500, 'REFERENCE_CHECK_FAILED');
  }
  if (!uniq.ok) {
    return fail(
      res,
      uniq.message,
      uniq.code === 'DUPLICATE_REFERENCE' ? 409 : 422,
      uniq.code,
      uniq.existing || null
    );
  }

  try {
    const user = await adminService.findUser({ userId: user_id, email, phone });
    if (!user) return fail(res, 'User not found', 404, 'USER_NOT_FOUND');

    const result = await adminService.manualFund({
      adminId: admin.id,
      adminEmail: admin.email,
      adminName: admin.name,
      userId: user.id,
      amount: Number(amount),
      reason: reason ? String(reason).trim() : String(reference).trim(),
      source,
      adminReference: String(reference).trim(), // ⭐ persist for future uniqueness checks
    });

    try {
      adminEventBus.emitAdmin('admin-funded', {
        kind: 'manual_fund',
        userId: user.id,
        amount: Number(amount),
        reference: String(reference).trim(),
        reason: reason || null,
        source,
        transaction: result.transaction || null,
      });
    } catch (_) {}

    return ok(
      res,
      { ...result, user: { id: user.id, email: user.email } },
      'User funded'
    );
  } catch (err) {
    console.error('[admin.manualFund]', err);
    /* ⭐ Race-condition safety: DB unique constraint on reference
       surfaces as 23505 — translate to the same 409 shape. */
    if (err.code === '23505' || /duplicate key/i.test(err.message || '')) {
      return fail(res, 'This reference has already been used', 409, 'DUPLICATE_REFERENCE');
    }
    return fail(res, err.message || 'Funding failed', 500, 'FUND_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   MANUAL DEBIT
   Body: { user_id|email|phone, amount, reference, reason?, source? }
   ⭐ `reference` is required + unique (same rules as manualFund).
   ════════════════════════════════════════════════════════════ */
export async function manualDebit(req, res) {
  const admin = {
    id: req.user?._id || req.user?.id || req.user?.userId,
    email: req.user?.email || null,
    name: req.user?.name || null,
  };
  if (!admin.id) return fail(res, 'Unauthorized', 401, 'UNAUTHORIZED');

  const {
    user_id, email, phone, amount,
    reference,            // ⭐ required + unique
    reason = null,        // optional description
    source = 'correction',
  } = req.body || {};

  if (!user_id && !email && !phone) {
    return fail(res, 'Provide user_id, email, or phone', 400, 'MISSING_USER_REF');
  }
  if (!amount || Number(amount) <= 0) {
    return fail(res, 'amount must be > 0', 400, 'INVALID_AMOUNT');
  }

  /* ⭐ Uniqueness gate — BEFORE any wallet movement */
  let uniq;
  try {
    uniq = await assertUniqueAdminReference({ reference, kind: 'manual_debit' });
  } catch (e) {
    console.error('[admin.manualDebit] uniqueness check failed:', e);
    return fail(res, `Could not verify reference uniqueness: ${e.message}`, 500, 'REFERENCE_CHECK_FAILED');
  }
  if (!uniq.ok) {
    return fail(
      res,
      uniq.message,
      uniq.code === 'DUPLICATE_REFERENCE' ? 409 : 422,
      uniq.code,
      uniq.existing || null
    );
  }

  try {
    const user = await adminService.findUser({ userId: user_id, email, phone });
    if (!user) return fail(res, 'User not found', 404, 'USER_NOT_FOUND');

    const result = await adminService.manualDebit({
      adminId: admin.id,
      adminEmail: admin.email,
      adminName: admin.name,
      userId: user.id,
      amount: Number(amount),
      reason: reason ? String(reason).trim() : String(reference).trim(),
      source,
      adminReference: String(reference).trim(), // ⭐ persist for future uniqueness checks
    });

    try {
      adminEventBus.emitAdmin('admin-debited', {
        kind: 'manual_debit',
        userId: user.id,
        amount: Number(amount),
        reference: String(reference).trim(),
        reason: reason || null,
        source,
        transaction: result.transaction || null,
      });
    } catch (_) {}

    return ok(
      res,
      { ...result, user: { id: user.id, email: user.email } },
      'User debited'
    );
  } catch (err) {
    console.error('[admin.manualDebit]', err);
    if (err.code === '23505' || /duplicate key/i.test(err.message || '')) {
      return fail(res, 'This reference has already been used', 409, 'DUPLICATE_REFERENCE');
    }
    const status = err.code === 'INSUFFICIENT_BALANCE' ? 400 : 500;
    return fail(res, err.message || 'Debit failed', status, err.code || 'DEBIT_FAILED', err.data);
  }
}

/* ════════════════════════════════════════════════════════════
   USER LOOKUP (manual fund/debit helper)
   ════════════════════════════════════════════════════════════ */

export async function lookupUser(req, res) {
  const { user_id, email, phone } = req.query || {};
  if (!user_id && !email && !phone) {
    return fail(res, 'Provide user_id, email, or phone', 400, 'MISSING_USER_REF');
  }
  try {
    const user = await adminService.findUser({ userId: user_id, email, phone });
    if (!user) return fail(res, 'User not found', 404, 'USER_NOT_FOUND');

    const { rows: wRows } = await query(
      `SELECT balance, held_balance FROM wallets WHERE user_id = $1 LIMIT 1`,
      [user.id]
    );
    const wallet = wRows[0] || { balance: 0, held_balance: 0 };

    return ok(
      res,
      {
        user: {
          ...user,
          balance: money(wallet.balance),
          held_balance: money(wallet.held_balance),
        },
      },
      'User found'
    );
  } catch (err) {
    console.error('[admin.lookupUser]', err);
    return fail(res, err.message || 'Lookup failed', 500, 'LOOKUP_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   ADMIN ACTIONS LOG
   ════════════════════════════════════════════════════════════ */

export async function listActions(req, res) {
  try {
    const limit = Math.min(Number(req.query.limit) || 30, MAX_ARCHIVE_LIMIT);
    const action_type = req.query.action_type || null;
    const actions = await adminService.listRecentActions({ limit, actionType: action_type });
    return ok(res, { actions }, 'Actions fetched');
  } catch (err) {
    console.error('[admin.listActions]', err);
    return fail(res, err.message || 'Could not fetch actions', 500, 'ACTIONS_FETCH_FAILED');
  }
}

export async function fundingStats(req, res) {
  try {
    const days = Math.min(Number(req.query.days) || 7, 90);
    const stats = await adminService.getFundingStats(days);
    return ok(res, { stats }, 'Funding stats fetched');
  } catch (err) {
    console.error('[admin.fundingStats]', err);
    return fail(res, err.message || 'Could not fetch funding stats', 500, 'FUNDING_STATS_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   ARCHIVED TRANSACTIONS
   ════════════════════════════════════════════════════════════ */

export async function listArchivedTransactions(req, res) {
  try {
    const result = await adminService.searchArchivedTransactions({
      query: req.query.q,
      userId: req.query.user_id,
      page: Number(req.query.page) || 1,
      limit: Math.min(Number(req.query.limit) || 20, MAX_ARCHIVE_LIMIT),
      includeTotal: req.query.include_total === '1',
    });
    return ok(res, result, 'Archived transactions fetched');
  } catch (err) {
    console.error('[admin.listArchivedTransactions]', err);
    return fail(res, err.message || 'Could not fetch archive', 500, 'ARCHIVE_FETCH_FAILED');
  }
}

export async function triggerArchive(req, res) {
  try {
    const result = await archiveAndTrimTransactions();
    return ok(res, result, 'Archive completed');
  } catch (err) {
    console.error('[admin.triggerArchive]', err);
    return fail(res, err.message || 'Archive failed', 500, 'ARCHIVE_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   MISMATCHES
   ════════════════════════════════════════════════════════════ */

export async function listMismatches(req, res) {
  try {
    const rows = await adminService.listMismatches({
      resolved: req.query.resolved === 'true',
      limit: Math.min(Number(req.query.limit) || 50, 100),
    });
    return ok(res, { mismatches: rows }, 'Mismatches fetched');
  } catch (err) {
    console.error('[admin.listMismatches]', err);
    return fail(res, err.message || 'Could not fetch mismatches', 500, 'MISMATCHES_FETCH_FAILED');
  }
}

export async function resolveMismatch(req, res) {
  try {
    const adminId = req.user?._id || req.user?.id || req.user?.userId;
    const { id } = req.params;
    const { note } = req.body || {};
    const row = await adminService.resolveMismatch({
      mismatchId: Number(id),
      note,
      adminId,
    });
    return ok(res, row, 'Mismatch resolved');
  } catch (err) {
    console.error('[admin.resolveMismatch]', err);
    return fail(res, err.message || 'Could not resolve mismatch', 500, 'RESOLVE_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   WALLET DRIFT
   ════════════════════════════════════════════════════════════ */

export async function listWalletDrift(req, res) {
  try {
    const rows = await adminService.listWalletDrift();
    return ok(res, { drift: rows }, 'Wallet drift fetched');
  } catch (err) {
    console.error('[admin.listWalletDrift]', err);
    return fail(res, err.message || 'Could not fetch drift', 500, 'DRIFT_FETCH_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   DEFAULT EXPORT
   ════════════════════════════════════════════════════════════ */

export default {
  getUsers,
  getUser,
  updateUserRole,
  getTransactions,
  getTransaction,
  getStats,
  getDatashopWallet,
  getDashboard,
  manualFund,
  manualDebit,
  lookupUser,
  listActions,
  fundingStats,
  listArchivedTransactions,
  triggerArchive,
  listMismatches,
  resolveMismatch,
  listWalletDrift,
};