// controllers/data.controller.js
// ============================================================
// Albarka — Data Controller (HTTP layer only)
//   ⭐ Thin layer — all business logic in data.service.js
//   ⭐ Wraps every response in { success, data } or { success, error }
//   ⭐ Now handles TIMEOUT-SAFE purchases:
//      - status: 'success'    → 200
//      - status: 'processing' → 200 (ambiguous — user sees "Processing")
//      - status: 'failed'     → 200 (with failure data; frontend shows error)
//      - definite 4xx from provider → 502
//   ⭐ v11 changes:
//      - PLAN_UNAVAILABLE now 409 (refresh signal)
//      - PRICE_CHANGED now 409 (loss guard signal)
//      - getPurchaseSummary() appended
//   ⭐ v12 changes:
//      - every purchase/status response includes a normalized `receipt`
//        object with balance_before / balance_after + all receipt fields
//   ⭐ v14 changes:
//      - duplicate-purchase guard added at top of purchase()
// ============================================================

import * as dataService from '../services/data.service.js';
import { checkDuplicate } from '../utils/duplicateGuard.js';

/* ============================================================
   Helper — build a normalized receipt object from a service result
   ============================================================ */
function buildReceipt(result) {
  if (!result || typeof result !== 'object') return null;

  const meta = result.metadata || result.meta || {};

  // Pull balance fields from wherever the service placed them
  const balanceBefore =
    result.balance_before ??
    result.balanceBefore ??
    meta.balance_before ??
    meta.balanceBefore ??
    null;

  const balanceAfter =
    result.balance_after ??
    result.balanceAfter ??
    meta.balance_after ??
    meta.balanceAfter ??
    null;

  return {
    // identity
    id:                 result.id ?? result.transaction_id ?? null,
    reference:          result.reference ?? null,
    provider_reference: result.provider_reference ?? result.providerReference ?? null,

    // service / product
    service:            result.service ?? 'data',
    network:            result.network ?? result.network_name ?? meta.network ?? null,
    network_name:       result.network_name ?? meta.network_name ?? null,
    phone:              result.phone ?? meta.phone ?? null,
    plan_id:            result.plan_id ?? result.planId ?? meta.plan_id ?? null,
    product_name:       result.product_name ?? meta.product_name ?? null,
    bundle:             result.bundle ?? result.bundle_name ?? meta.bundle ?? null,
    bundle_size:        result.bundle_size ?? result.size ?? meta.bundle_size ?? null,
    validity:           result.validity ?? meta.validity ?? null,

    // money
    amount:             result.amount ?? result.user_paid ?? meta.user_paid ?? null,
    value:              result.value ?? result.data_value ?? meta.data_value ?? null,
    discount:           result.discount ?? result.discount_amount ?? meta.user_discount_amt ?? 0,
    discount_percent:   result.discount_percent ?? meta.user_discount_pct ?? 0,
    cost_price:         result.cost_price ?? meta.cost_price ?? null,
    profit:             result.profit ?? meta.profit ?? null,

    // wallet
    balance_before:     balanceBefore,
    balance_after:      balanceAfter,

    // status
    status:             result.status ?? 'processing',
    outcome:            result.outcome ?? null,
    remark:             result.remark ?? result.description ?? null,
    ambiguous:          !!result.ambiguous,
    hint:               result.hint ?? null,

    // timestamps
    created_at:         result.created_at ?? result.createdAt ?? null,
    updated_at:         result.updated_at ?? result.updatedAt ?? null,
  };
}

/* ============================================================
   GET /data/networks
   ============================================================ */
export async function getNetworks(req, res) {
  try {
    const networks = await dataService.getNetworks();
    res.json({ success: true, data: { networks } });
  } catch (err) {
    console.error('[data.getNetworks]', err);
    res.status(500).json({
      success: false,
      message: err.message || 'Failed to load networks',
    });
  }
}

/* ============================================================
   GET /data/categories?network=all
   ============================================================ */
export async function getCategories(req, res) {
  try {
    const network = String(req.query.network || 'all');
    const categories = await dataService.getCategories(network);
    res.json({ success: true, data: { categories } });
  } catch (err) {
    console.error('[data.getCategories]', err);
    res.status(500).json({
      success: false,
      message: err.message || 'Failed to load categories',
    });
  }
}

/* ============================================================
   GET /data/bundles?network=mtn[&category=SHARE]
   ============================================================ */
export async function getBundles(req, res) {
  try {
    const network  = String(req.query.network  || '').toLowerCase();
    const category = String(req.query.category || '');

    if (!network) {
      return res.status(400).json({
        success: false,
        message: 'network is required',
      });
    }

    const bundles = await dataService.getBundles({ network, category });
    res.json({ success: true, data: { bundles } });
  } catch (err) {
    console.error('[data.getBundles]', err);
    res.status(500).json({
      success: false,
      message: err.message || 'Failed to load bundles',
    });
  }
}

/* ============================================================
   POST /data/verify-customer
   Body: { phone, product_name }
   ============================================================ */
export async function verifyCustomer(req, res) {
  try {
    const { phone, product_name, plan_id } = req.body || {};
    const productName = product_name || plan_id;

    if (!phone || !productName) {
      return res.status(400).json({
        success: false,
        message: 'phone and product_name are required',
      });
    }

    const result = await dataService.verifyCustomer({ phone, productName });
    res.json({ success: true, data: result });
  } catch (err) {
    console.error('[data.verifyCustomer]', err);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || 'Verification failed',
    });
  }
}

/* ============================================================
   POST /data/purchase
   Body: { plan_id, phone, mode, payment_method }
   ------------------------------------------------------------
   Response shapes:

   ✅ SUCCESS
      200 { success: true, data: { status: 'success', reference, receipt } }

   ⏳ PROCESSING (ambiguous — timeout / network died)
      200 { success: true, data: { status: 'processing', ambiguous: true,
                                    reference, remark, receipt } }

   ❌ FAILED (Datashop explicitly rejected)
      200 { success: true, data: { status: 'failed', reference, remark, receipt } }

   🚫 DUPLICATE PURCHASE (same plan + same phone + same amount, within window)
      409 { success: false, code: 'DUPLICATE_PURCHASE', message,
            data: { service, reference, existing_status, already_delivered,
                    created_at, seconds_ago } }

   🚫 INSUFFICIENT BALANCE
      400 { success: false, code: 'INSUFFICIENT_BALANCE', message, data }

   🚫 INVALID PHONE / PLAN
      400 { success: false, code: 'INVALID_PHONE' | 'INVALID_PLAN', ... }

   🚫 PLAN UNAVAILABLE
      409 { success: false, code: 'PLAN_UNAVAILABLE', message }

   🚫 PRICE CHANGED (sell_price < cost_price — loss guard)
      409 { success: false, code: 'PRICE_CHANGED', message, data: { plan_id, live_cost, sell_price } }

   🚫 PROVIDER ERROR (unrecoverable from service's perspective)
      502 { success: false, code: 'PURCHASE_FAILED', message }
   ============================================================ */
export async function purchase(req, res) {
  const userId = req.user?._id || req.user?.id || req.user?.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const {
    plan_id,
    phone,
    mode = 'single',
    payment_method = 'wallet',
  } = req.body || {};

  if (!plan_id || !phone) {
    return res.status(400).json({
      success: false,
      message: 'plan_id and phone are required',
    });
  }

  /* ─────────────────────────────────────────────────────────
     ⭐ DUPLICATE-PURCHASE GUARD
     Same plan + same phone + same amount within the window
     (1s – 5min, default 60s) → reject BEFORE any wallet hold.
     Blocks regardless of previous status (PENDING/PROCESSING/SUCCESS).
     ───────────────────────────────────────────────────────── */
  {
    const dupe = await checkDuplicate({
      userId,
      service: 'DATA',
      body: { plan_id, phone, amount: req.body?.amount },
    });
    if (dupe.duplicate) return res.status(409).json(dupe.payload);
  }

  try {
    const result = await dataService.purchaseData({
      userId,
      planId: plan_id,
      phone,
      mode,
      paymentMethod: payment_method,
    });

    /* ─────────────────────────────────────────────────────────
       purchaseData never throws for ambiguous timeouts —
       it returns a result with status: 'success' | 'processing' | 'failed'.
       All three are "successful API calls" from the client's perspective,
       so we return 200 and let the frontend branch on `result.status`.
       ───────────────────────────────────────────────────────── */
    const httpStatus = 200;

    /* Tag the response so the frontend knows exactly what happened */
    const payload = {
      ...result,
      /* Explicit field so frontend can never miss the case */
      outcome:
        result.status === 'success'    ? 'success'    :
        result.status === 'processing' ? 'processing' :
        result.status === 'failed'     ? 'failed'     :
        'unknown',
      /* When ambiguous, expose a client-friendly hint */
      hint: result.ambiguous
        ? 'We are confirming with the provider. This will finish shortly.'
        : null,
      /* ⭐ Full receipt — always present, in every outcome */
      receipt: buildReceipt({
        ...result,
        outcome:
          result.status === 'success'    ? 'success'    :
          result.status === 'processing' ? 'processing' :
          result.status === 'failed'     ? 'failed'     :
          'unknown',
        hint: result.ambiguous
          ? 'We are confirming with the provider. This will finish shortly.'
          : null,
      }),
    };

    res.status(httpStatus).json({ success: true, data: payload });
  } catch (err) {
    /* Only DEFINITE errors land here (service re-throws those).
       Ambiguous timeouts never reach this catch — they return
       as status: 'processing' above. */
    console.error('[data.purchase]', err);

    const code = err.code || 'PURCHASE_FAILED';

    const status =
      code === 'INSUFFICIENT_BALANCE' ? 400 :
      code === 'NETWORK_MISMATCH'     ? 400 :
      code === 'INVALID_PHONE'        ? 400 :
      code === 'INVALID_PLAN'         ? 400 :
      code === 'PLAN_UNAVAILABLE'     ? 409 :
      code === 'PRICE_CHANGED'        ? 409 :
      code === 'PRODUCT_NOT_FOUND'    ? 404 :
      code === 'PROVIDER_REJECTED'    ? 502 :
      code === 'PURCHASE_FAILED'      ? 502 :
      500;

    res.status(status).json({
      success: false,
      code,
      message: err.message || 'Purchase failed',
      data:    err.data  || null,
    });
  }
}

/* ============================================================
   GET /data/status?reference=...
   ------------------------------------------------------------
   Used by the frontend to poll while a tx is PROCESSING.
   Also auto-releases/drops the wallet hold if status changed.

   Response shapes:

   ✅ 200 { success: true, data: { status: 'success',    reference, receipt } }
   ❌ 200 { success: true, data: { status: 'failed',     reference, receipt } }
   ⏳ 200 { success: true, data: { status: 'processing', reference, receipt } }
   ============================================================ */
export async function getStatus(req, res) {
  try {
    const reference = String(req.query.reference || '').trim();
    if (!reference) {
      return res.status(400).json({
        success: false,
        message: 'reference is required',
      });
    }

    const data = await dataService.getStatus(reference);

    /* Normalize the status field so the frontend can rely on it */
    const normalizedStatus =
      data.status === 'success'    ? 'success'    :
      data.status === 'failed'     ? 'failed'     :
      data.status === 'processing' ? 'processing' :
      data.status === 'pending'    ? 'processing' :
      'processing';

    res.json({
      success: true,
      data: {
        ...data,
        status: normalizedStatus,
        /* ⭐ Full receipt on every poll */
        receipt: buildReceipt({ ...data, status: normalizedStatus }),
      },
    });
  } catch (err) {
    console.error('[data.getStatus]', err);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || 'Failed to fetch status',
    });
  }
}

/* ============================================================
   GET /data/summary   (appended)
   ------------------------------------------------------------
   200 {
     success: true,
     data: {
       today:     { count, total, success, failed, processing },
       yesterday: { count, total, success, failed, processing }
     }
   }
   ============================================================ */
export async function getPurchaseSummary(req, res) {
  try {
    const userId = req.user?._id || req.user?.id || req.user?.userId;
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const summary = await dataService.getPurchaseSummary(userId);
    res.json({ success: true, data: summary });
  } catch (err) {
    console.error('[data.getPurchaseSummary]', err);
    res.status(500).json({
      success: false,
      message: err.message || 'Failed to load summary',
    });
  }
}

/* ============================================================
   Default export
   ============================================================ */
export default {
  getNetworks,
  getCategories,
  getBundles,
  verifyCustomer,
  purchase,
  getStatus,
  getPurchaseSummary,
};