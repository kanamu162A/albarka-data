// controllers/adminPricing.controller.js
// ============================================================
// Albarka Data — Admin Pricing (Data Plans)
//   ⭐ List plans with cost + sell + profit + availability
//   ⭐ Update sell/cost/active state
//   ⭐ Hide/unhide bundles (users still see them as "unavailable")
//   ⭐ Bulk operations with audit trail
// ============================================================

import { query } from '../config/database.js';

/* ════════════════════════════════════════════════════════════
   HELPERS
   ════════════════════════════════════════════════════════════ */

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 200;

function paging(req) {
  const rawLimit = parseInt(req.query.limit, 10);
  return {
    limit: Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : DEFAULT_LIMIT, 1), MAX_LIMIT),
    offset: Math.max(parseInt(req.query.offset, 10) || 0, 0),
  };
}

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

function fail(res, message, status = 400, code = null, details = null) {
  const payload = { success: false, message, error: { code: code || `HTTP_${status}`, status } };
  if (details) payload.error.details = details;
  return res.status(status).json(payload);
}

/** Shape a plan row (from data_plans) into a stable, typed response. */
function shapePlan(r) {
  const cost = Number(r.cost_price || 0);
  const sell = Number(r.sell_price || 0);
  const profit = Math.round((sell - cost) * 100) / 100;
  const marginPct = cost > 0 ? Math.round(((sell - cost) / cost) * 10000) / 100 : 0;

  return {
    plan_id: r.plan_id,
    provider: r.provider,
    category: r.category,
    display_name: r.display_name,
    validity: r.validity || '',
    cost_price: cost,
    sell_price: sell,
    profit,
    margin_pct: marginPct,

    // Availability — the "hide bundle" feature
    is_active: r.is_active === true,
    is_available: r.is_active === true,       // alias for convenience
    available: r.is_active === true,          // matches frontend's b.available
    disabled_reason: r.disabled_reason || null,
    disabled_by: r.disabled_by || null,
    disabled_at: r.disabled_at || null,

    updated_at: r.updated_at,
  };
}

/* ════════════════════════════════════════════════════════════
   GET /admin/data-plans
   Optional: ?network=MTN&category=SME&search=1gb&availability=all|active|disabled
   ════════════════════════════════════════════════════════════ */
export async function listDataPlans(req, res) {
  try {
    const { limit, offset } = paging(req);
    const params = [];
    const where = [];

    const network = String(req.query.network || '').trim().toUpperCase();
    const category = String(req.query.category || '').trim().toUpperCase();
    const search = String(req.query.search || '').trim();
    const availability = String(req.query.availability || 'all').toLowerCase();

    if (network) { params.push(network); where.push(`UPPER(provider) = $${params.length}`); }
    if (category) { params.push(category); where.push(`UPPER(category) = $${params.length}`); }

    if (search) {
      params.push(`%${search}%`);
      where.push(`(plan_id ILIKE $${params.length} OR display_name ILIKE $${params.length})`);
    }

    if (availability === 'active') where.push(`is_active = TRUE`);
    else if (availability === 'disabled') where.push(`is_active = FALSE`);

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    params.push(limit, offset);

    const { rows } = await query(
      `SELECT plan_id, provider, category, display_name, validity,
              cost_price, sell_price, is_active,
              disabled_reason, disabled_by, disabled_at,
              updated_at
         FROM data_plans
         ${whereSql}
         ORDER BY provider ASC, category ASC, cost_price ASC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    // Breakdown counts (cheap, single query)
    const { rows: counts } = await query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE is_active = TRUE)::int  AS active,
         COUNT(*) FILTER (WHERE is_active = FALSE)::int AS disabled
       FROM data_plans
       ${whereSql}`
    ).catch(() => ({ rows: [{ total: rows.length, active: rows.length, disabled: 0 }] }));

    const plans = rows.map(shapePlan);

    return ok(
      res,
      {
        plans,
        total: plans.length,
        counts: counts[0] || { total: plans.length, active: plans.length, disabled: 0 },
        limit,
        offset,
      },
      'Plans fetched'
    );
  } catch (err) {
    console.error('[adminPricing.listDataPlans]', err);
    return fail(res, 'Could not load plans', 500, 'PLANS_FETCH_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   PATCH /admin/data-plans/:planId
   Body: { sell_price?, cost_price?, is_active?, disabled_reason? }
   ════════════════════════════════════════════════════════════ */
export async function updateDataPlan(req, res) {
  try {
    const planId = String(req.params.planId || '').trim();
    if (!planId) return fail(res, 'planId required', 400, 'MISSING_PLAN_ID');

    const adminId = req.user?._id || req.user?.id || req.user?.userId || null;
    const { sell_price, cost_price, is_active, disabled_reason } = req.body || {};

    const sets = [];
    const params = [];

    if (sell_price != null) {
      const v = Number(sell_price);
      if (!Number.isFinite(v) || v < 0 || v > 1_000_000) {
        return fail(res, 'Invalid sell_price', 400, 'INVALID_SELL_PRICE');
      }
      params.push(Math.round(v * 100) / 100);
      sets.push(`sell_price = $${params.length}`);
    }

    if (cost_price != null) {
      const v = Number(cost_price);
      if (!Number.isFinite(v) || v < 0 || v > 1_000_000) {
        return fail(res, 'Invalid cost_price', 400, 'INVALID_COST_PRICE');
      }
      params.push(Math.round(v * 100) / 100);
      sets.push(`cost_price = $${params.length}`);
    }

    if (is_active != null) {
      const active = Boolean(is_active);
      params.push(active);
      sets.push(`is_active = $${params.length}`);

      if (!active) {
        // Record who disabled it and why (for audit)
        params.push(adminId);
        sets.push(`disabled_by = $${params.length}`);

        params.push(new Date().toISOString());
        sets.push(`disabled_at = $${params.length}`);

        if (disabled_reason) {
          params.push(String(disabled_reason).slice(0, 500));
          sets.push(`disabled_reason = $${params.length}`);
        } else {
          sets.push(`disabled_reason = NULL`);
        }
      } else {
        // Re-enabling → clear the disable metadata
        sets.push(`disabled_by = NULL`);
        sets.push(`disabled_at = NULL`);
        sets.push(`disabled_reason = NULL`);
      }
    } else if (disabled_reason != null) {
      // Updating reason without changing active state (edit the note)
      params.push(String(disabled_reason).slice(0, 500));
      sets.push(`disabled_reason = $${params.length}`);
    }

    if (!sets.length) return fail(res, 'Nothing to update', 400, 'NOTHING_TO_UPDATE');

    sets.push(`updated_at = NOW()`);
    params.push(planId);

    const { rows } = await query(
      `UPDATE data_plans
          SET ${sets.join(', ')}
        WHERE plan_id = $${params.length}
        RETURNING plan_id, provider, category, display_name, validity,
                  cost_price, sell_price, is_active,
                  disabled_reason, disabled_by, disabled_at,
                  updated_at`,
      params
    );

    if (!rows[0]) return fail(res, 'Plan not found', 404, 'PLAN_NOT_FOUND');

    return ok(res, { plan: shapePlan(rows[0]) }, 'Plan updated');
  } catch (err) {
    console.error('[adminPricing.updateDataPlan]', err);
    return fail(res, 'Could not update plan', 500, 'PLAN_UPDATE_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   POST /admin/data-plans/:planId/availability
   Dedicated endpoint for hide/unhide
   Body: { is_active: boolean, disabled_reason?: string }
   ════════════════════════════════════════════════════════════ */
export async function setPlanAvailability(req, res) {
  try {
    const planId = String(req.params.planId || '').trim();
    if (!planId) return fail(res, 'planId required', 400, 'MISSING_PLAN_ID');

    const adminId = req.user?._id || req.user?.id || req.user?.userId || null;
    const { is_active, disabled_reason } = req.body || {};

    if (typeof is_active !== 'boolean') {
      return fail(res, 'is_active must be a boolean', 400, 'INVALID_IS_ACTIVE');
    }

    let sql;
    let params;

    if (is_active === true) {
      sql = `
        UPDATE data_plans
           SET is_active = TRUE,
               disabled_by = NULL,
               disabled_at = NULL,
               disabled_reason = NULL,
               updated_at = NOW()
         WHERE plan_id = $1
         RETURNING plan_id, provider, category, display_name, validity,
                   cost_price, sell_price, is_active,
                   disabled_reason, disabled_by, disabled_at,
                   updated_at
      `;
      params = [planId];
    } else {
      sql = `
        UPDATE data_plans
           SET is_active = FALSE,
               disabled_by = $2,
               disabled_at = NOW(),
               disabled_reason = $3,
               updated_at = NOW()
         WHERE plan_id = $1
         RETURNING plan_id, provider, category, display_name, validity,
                   cost_price, sell_price, is_active,
                   disabled_reason, disabled_by, disabled_at,
                   updated_at
      `;
      params = [
        planId,
        adminId,
        disabled_reason ? String(disabled_reason).slice(0, 500) : 'Temporarily unavailable',
      ];
    }

    const { rows } = await query(sql, params);
    if (!rows[0]) return fail(res, 'Plan not found', 404, 'PLAN_NOT_FOUND');

    return ok(
      res,
      { plan: shapePlan(rows[0]) },
      is_active ? 'Plan is now available' : 'Plan hidden — users will see it as unavailable'
    );
  } catch (err) {
    console.error('[adminPricing.setPlanAvailability]', err);
    return fail(res, 'Could not update availability', 500, 'AVAILABILITY_UPDATE_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   POST /admin/data-plans/bulk
   Body: { updates: [{ plan_id, sell_price?, cost_price?, is_active? }] }
   ════════════════════════════════════════════════════════════ */
export async function bulkUpdatePrices(req, res) {
  try {
    const adminId = req.user?._id || req.user?.id || req.user?.userId || null;
    const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
    if (!updates.length) return fail(res, 'updates array is required', 400, 'MISSING_UPDATES');
    if (updates.length > 500) return fail(res, 'Max 500 updates per request', 400, 'TOO_MANY_UPDATES');

    let updated = 0;
    const errors = [];

    for (const u of updates) {
      const planId = String(u.plan_id || '').trim();
      if (!planId) { errors.push({ plan_id: planId, reason: 'missing plan_id' }); continue; }

      const sets = [];
      const params = [];

      if (u.sell_price != null) {
        const v = Number(u.sell_price);
        if (!Number.isFinite(v) || v < 0 || v > 1_000_000) {
          errors.push({ plan_id: planId, reason: 'invalid sell_price' });
          continue;
        }
        params.push(Math.round(v * 100) / 100);
        sets.push(`sell_price = $${params.length}`);
      }

      if (u.cost_price != null) {
        const v = Number(u.cost_price);
        if (!Number.isFinite(v) || v < 0 || v > 1_000_000) {
          errors.push({ plan_id: planId, reason: 'invalid cost_price' });
          continue;
        }
        params.push(Math.round(v * 100) / 100);
        sets.push(`cost_price = $${params.length}`);
      }

      if (u.is_active != null) {
        const active = Boolean(u.is_active);
        params.push(active);
        sets.push(`is_active = $${params.length}`);

        if (!active) {
          params.push(adminId);
          sets.push(`disabled_by = $${params.length}`);
          sets.push(`disabled_at = NOW()`);
          params.push(u.disabled_reason ? String(u.disabled_reason).slice(0, 500) : 'Temporarily unavailable');
          sets.push(`disabled_reason = $${params.length}`);
        } else {
          sets.push(`disabled_by = NULL`);
          sets.push(`disabled_at = NULL`);
          sets.push(`disabled_reason = NULL`);
        }
      }

      if (!sets.length) {
        errors.push({ plan_id: planId, reason: 'nothing to update' });
        continue;
      }

      sets.push(`updated_at = NOW()`);
      params.push(planId);

      try {
        const { rowCount } = await query(
          `UPDATE data_plans SET ${sets.join(', ')} WHERE plan_id = $${params.length}`,
          params
        );
        if (rowCount > 0) updated++;
        else errors.push({ plan_id: planId, reason: 'not found' });
      } catch (e) {
        errors.push({ plan_id: planId, reason: e.message });
      }
    }

    return ok(res, { updated, errors }, `Updated ${updated} plan(s)`);
  } catch (err) {
    console.error('[adminPricing.bulkUpdatePrices]', err);
    return fail(res, 'Bulk update failed', 500, 'BULK_UPDATE_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   POST /admin/data-plans/bulk-availability
   Hide or unhide many plans in one call
   Body: { plan_ids: string[], is_active: boolean, disabled_reason?: string }
   ════════════════════════════════════════════════════════════ */
export async function bulkSetAvailability(req, res) {
  try {
    const adminId = req.user?._id || req.user?.id || req.user?.userId || null;
    const planIds = Array.isArray(req.body?.plan_ids) ? req.body.plan_ids.map(String) : [];
    const { is_active, disabled_reason } = req.body || {};

    if (!planIds.length) return fail(res, 'plan_ids array is required', 400, 'MISSING_PLAN_IDS');
    if (planIds.length > 500) return fail(res, 'Max 500 plans per request', 400, 'TOO_MANY_PLANS');
    if (typeof is_active !== 'boolean') {
      return fail(res, 'is_active must be a boolean', 400, 'INVALID_IS_ACTIVE');
    }

    let sql;
    let params;

    if (is_active === true) {
      sql = `
        UPDATE data_plans
           SET is_active = TRUE,
               disabled_by = NULL,
               disabled_at = NULL,
               disabled_reason = NULL,
               updated_at = NOW()
         WHERE plan_id = ANY($1::text[])
      `;
      params = [planIds];
    } else {
      sql = `
        UPDATE data_plans
           SET is_active = FALSE,
               disabled_by = $2,
               disabled_at = NOW(),
               disabled_reason = $3,
               updated_at = NOW()
         WHERE plan_id = ANY($1::text[])
      `;
      params = [
        planIds,
        adminId,
        disabled_reason ? String(disabled_reason).slice(0, 500) : 'Temporarily unavailable',
      ];
    }

    const { rowCount } = await query(sql, params);

    return ok(
      res,
      { updated: rowCount, requested: planIds.length },
      is_active ? `${rowCount} plan(s) now available` : `${rowCount} plan(s) hidden`
    );
  } catch (err) {
    console.error('[adminPricing.bulkSetAvailability]', err);
    return fail(res, 'Bulk availability update failed', 500, 'BULK_AVAILABILITY_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   GET /admin/data-plans/:planId/failure-stats
   Show how many recent failures this plan has → helps admin decide to hide it
   ════════════════════════════════════════════════════════════ */
export async function getPlanFailureStats(req, res) {
  try {
    const planId = String(req.params.planId || '').trim();
    if (!planId) return fail(res, 'planId required', 400, 'MISSING_PLAN_ID');

    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const since = new Date(Date.now() - days * 86400_000).toISOString();

    const { rows } = await query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE UPPER(status) = 'SUCCESS')::int AS successful,
         COUNT(*) FILTER (WHERE UPPER(status) = 'FAILED')::int  AS failed,
         COUNT(*) FILTER (WHERE UPPER(status) IN ('PENDING','PROCESSING'))::int AS pending,
         MAX(created_at) FILTER (WHERE UPPER(status) = 'FAILED') AS last_failure_at
       FROM transactions
       WHERE metadata->>'plan_id' = $1
         AND created_at >= $2::timestamptz`,
      [planId, since]
    );

    const r = rows[0] || {};
    const total = Number(r.total || 0);
    const failed = Number(r.failed || 0);
    const decided = Number(r.successful || 0) + failed;
    const failureRate = decided > 0 ? Math.round((failed / decided) * 1000) / 10 : 0;

    return ok(
      res,
      {
        plan_id: planId,
        window_days: days,
        total,
        successful: Number(r.successful || 0),
        failed,
        pending: Number(r.pending || 0),
        failure_rate_pct: failureRate,
        last_failure_at: r.last_failure_at,
        recommendation:
          failureRate >= 50
            ? 'high_failure — consider hiding'
            : failureRate >= 25
            ? 'watch'
            : 'healthy',
      },
      'Plan failure stats fetched'
    );
  } catch (err) {
    console.error('[adminPricing.getPlanFailureStats]', err);
    return fail(res, 'Could not fetch failure stats', 500, 'FAILURE_STATS_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   GET /admin/data-plans/unhealthy
   All plans with high failure rates (for admin "review" queue)
   Query: ?days=7&min_failures=5&min_rate=40
   ════════════════════════════════════════════════════════════ */
export async function listUnhealthyPlans(req, res) {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const minFailures = Math.max(Number(req.query.min_failures) || 5, 1);
    const minRate = Math.min(Math.max(Number(req.query.min_rate) || 40, 0), 100);
    const since = new Date(Date.now() - days * 86400_000).toISOString();

    const { rows } = await query(
      `WITH stats AS (
         SELECT
           metadata->>'plan_id' AS plan_id,
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE UPPER(status) = 'SUCCESS')::int AS successful,
           COUNT(*) FILTER (WHERE UPPER(status) = 'FAILED')::int  AS failed
         FROM transactions
         WHERE metadata->>'plan_id' IS NOT NULL
           AND created_at >= $1::timestamptz
         GROUP BY metadata->>'plan_id'
       )
       SELECT
         s.plan_id,
         s.total,
         s.successful,
         s.failed,
         ROUND(
           CASE WHEN (s.successful + s.failed) > 0
                THEN (s.failed::numeric / (s.successful + s.failed)) * 100
                ELSE 0 END, 1
         ) AS failure_rate_pct,
         p.provider,
         p.category,
         p.display_name,
         p.sell_price,
         p.is_active
       FROM stats s
       LEFT JOIN data_plans p ON p.plan_id = s.plan_id
       WHERE s.failed >= $2
         AND (s.successful + s.failed) > 0
         AND (s.failed::numeric / (s.successful + s.failed)) * 100 >= $3
       ORDER BY failure_rate_pct DESC, s.failed DESC
       LIMIT 50`,
      [since, minFailures, minRate]
    );

    return ok(
      res,
      {
        window_days: days,
        filters: { min_failures: minFailures, min_rate_pct: minRate },
        plans: rows.map((r) => ({
          plan_id: r.plan_id,
          provider: r.provider,
          category: r.category,
          display_name: r.display_name,
          sell_price: Number(r.sell_price || 0),
          total: Number(r.total || 0),
          successful: Number(r.successful || 0),
          failed: Number(r.failed || 0),
          failure_rate_pct: Number(r.failure_rate_pct || 0),
          is_active: r.is_active === true,
        })),
      },
      'Unhealthy plans fetched'
    );
  } catch (err) {
    console.error('[adminPricing.listUnhealthyPlans]', err);
    return fail(res, 'Could not fetch unhealthy plans', 500, 'UNHEALTHY_FETCH_FAILED');
  }
}

/* ════════════════════════════════════════════════════════════
   DEFAULT EXPORT
   ════════════════════════════════════════════════════════════ */

export default {
  listDataPlans,
  updateDataPlan,
  setPlanAvailability,
  bulkUpdatePrices,
  bulkSetAvailability,
  getPlanFailureStats,
  listUnhealthyPlans,
};