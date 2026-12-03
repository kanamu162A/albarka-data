// controllers/electricity.controller.js
// ============================================================
// Albarka data — Electricity Controller (thin HTTP layer)
//   Mirrors controllers/data.controller.js exactly.
//   ⭐ v2 changes:
//      - duplicate-purchase guard wired at top of purchase()
//        (service: 'ELECTRICITY')
//      - shared buildReceipt() helper → every purchase/status
//        response now carries a normalized `receipt` object
//        with balance_before / balance_after + all receipt fields
// ============================================================

import * as electricityService from '../services/electricity.service.js';
import { checkDuplicate } from '../utils/duplicateGuard.js';

/* ============================================================
   Helper — build a normalized receipt object from a service result
   ============================================================ */
function buildReceipt(result) {
  if (!result || typeof result !== 'object') return null;

  const meta = result.metadata || result.meta || {};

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
    service:            result.service ?? 'electricity',
    product_name:       result.product_name ?? meta.product_name ?? null,
    meter_number:       result.meter_number ?? result.meterNumber ?? meta.meter_number ?? null,
    meter_type:         result.meter_type ?? meta.meter_type ?? null,
    customer_name:      result.customer_name ?? meta.customer_name ?? null,
    address:            result.address ?? meta.address ?? null,
    disco:              result.disco ?? result.disco_name ?? meta.disco ?? null,

    // money
    amount:             result.amount ?? result.user_paid ?? meta.user_paid ?? null,
    value:              result.value ?? meta.value ?? null,
    token:              result.token ?? meta.token ?? null,
    units:              result.units ?? meta.units ?? null,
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

/* GET /api/v1/electricity/products */
export async function getProducts(req, res) {
  try {
    const data = await electricityService.getProducts();
    res.json({ success: true, data });
  } catch (err) {
    console.error('[electricity.getProducts]', err);
    res.status(500).json({ success: false, message: err.message || 'Failed to load products' });
  }
}

/* POST /api/v1/electricity/verify */
export async function verifyMeter(req, res) {
  try {
    const { product_name, meter_number } = req.body || {};
    if (!product_name || !meter_number) {
      return res.status(400).json({
        success: false,
        message: 'product_name and meter_number are required',
      });
    }

    const result = await electricityService.verifyMeter({
      productName: product_name,
      meterNumber: meter_number,
    });

    res.json({ success: true, data: result });
  } catch (err) {
    console.error('[electricity.verifyMeter]', err);
    res.status(err.statusCode || 400).json({
      success: false,
      code:    err.code || 'VERIFY_FAILED',
      message: err.message || 'Verification failed',
    });
  }
}

/* POST /api/v1/electricity/purchase
   ------------------------------------------------------------
   Response shapes:

   ✅ SUCCESS
      200 { success: true, data: { status: 'success', reference, receipt } }

   ⏳ PROCESSING (ambiguous — timeout / network died)
      200 { success: true, data: { status: 'processing', ambiguous: true,
                                    reference, remark, receipt } }

   ❌ FAILED (provider explicitly rejected)
      200 { success: true, data: { status: 'failed', reference, remark, receipt } }

   🚫 DUPLICATE PURCHASE (same product + meter + amount, within window)
      409 { success: false, code: 'DUPLICATE_PURCHASE', message,
            data: { service, reference, existing_status, already_delivered,
                    created_at, seconds_ago } }

   🚫 INSUFFICIENT BALANCE / WALLET ISSUES / INVALID INPUT
      400 { success: false, code, message, data }

   🚫 INVALID PRODUCT
      404 { success: false, code: 'INVALID_PRODUCT', message }

   🚫 PROVIDER ERROR
      502 { success: false, code: 'PROVIDER_REJECTED' | 'PURCHASE_FAILED', message }
   ------------------------------------------------------------ */
export async function purchase(req, res) {
  const userId = req.user?._id || req.user?.id || req.user?.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const {
    product_name,
    meter_number,
    amount,
    payment_method = 'wallet',
  } = req.body || {};

  if (!product_name || !meter_number || !amount) {
    return res.status(400).json({
      success: false,
      message: 'product_name, meter_number and amount are required',
    });
  }

  /* ─────────────────────────────────────────────────────────
     ⭐ DUPLICATE-PURCHASE GUARD
     Same product + same meter + same amount within the window
     (1s – 5min, default 120s for ELECTRICITY) → reject BEFORE
     any wallet hold. Blocks regardless of previous status
     (PENDING / PROCESSING / SUCCESS).
     ───────────────────────────────────────────────────────── */
  {
    const dupe = await checkDuplicate({
      userId,
      service: 'ELECTRICITY',
      body: { product_name, meter_number, amount },
    });
    if (dupe.duplicate) return res.status(409).json(dupe.payload);
  }

  try {
    const result = await electricityService.purchaseElectricity({
      userId,
      productName:   product_name,
      meterNumber:   meter_number,
      amount,
      paymentMethod: payment_method,
    });

    /* Same timeout-safe contract as data: never throw for ambiguous;
       return 200 and let the frontend branch on `result.status`. */
    const outcome =
      result.status === 'success'    ? 'success'    :
      result.status === 'processing' ? 'processing' :
      result.status === 'failed'     ? 'failed'     :
      'unknown';

    const hint = result.ambiguous
      ? 'We are confirming with the provider. This will finish shortly.'
      : null;

    res.status(200).json({
      success: true,
      data: {
        ...result,
        outcome,
        hint,
        /* ⭐ Full receipt — always present, in every outcome */
        receipt: buildReceipt({ ...result, outcome, hint }),
      },
    });
  } catch (err) {
    console.error('[electricity.purchase]', err);

    const code = err.code || 'PURCHASE_FAILED';
    const status =
      code === 'INSUFFICIENT_BALANCE'  ? 400 :
      code === 'WALLET_NOT_FOUND'      ? 400 :
      code === 'WALLET_INACTIVE'       ? 400 :
      code === 'INVALID_METER'         ? 400 :
      code === 'INVALID_PRODUCT'       ? 404 :
      code === 'PRODUCT_UNAVAILABLE'   ? 400 :
      code === 'INVALID_AMOUNT'        ? 400 :
      code === 'AMOUNT_TOO_LOW'        ? 400 :
      code === 'AMOUNT_TOO_HIGH'       ? 400 :
      code === 'PROVIDER_REJECTED'     ? 502 :
      code === 'PURCHASE_FAILED'       ? 502 :
      500;

    res.status(status).json({
      success: false,
      code,
      message: err.message || 'Purchase failed',
      data:    err.data || null,
    });
  }
}

/* GET /api/v1/electricity/status?reference=...
   ------------------------------------------------------------
   Polled while a tx is PROCESSING. Now includes the full receipt.
   ------------------------------------------------------------ */
export async function getStatus(req, res) {
  try {
    const reference = String(req.query.reference || '').trim();
    if (!reference) {
      return res.status(400).json({ success: false, message: 'reference is required' });
    }

    const data = await electricityService.getStatus(reference);

    const normalizedStatus =
      data.status === 'success'    ? 'success'    :
      data.status === 'failed'     ? 'failed'     :
      data.status === 'pending'    ? 'processing' :
      data.status === 'processing' ? 'processing' : 'processing';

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
    console.error('[electricity.getStatus]', err);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || 'Failed to fetch status',
    });
  }
}

/* GET /api/v1/electricity/history */
export async function getHistory(req, res) {
  try {
    const userId = req.user?._id || req.user?.id || req.user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const items = await electricityService.getHistory({ userId, limit });
    res.json({ success: true, data: { items } });
  } catch (err) {
    console.error('[electricity.getHistory]', err);
    res.status(500).json({ success: false, message: err.message || 'Failed to load history' });
  }
}

export default { getProducts, verifyMeter, purchase, getStatus, getHistory };