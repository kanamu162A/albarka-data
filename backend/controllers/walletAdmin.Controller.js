// controllers/walletAdmin.controller.js
// ============================================================
// ALBARKA — Admin Wallet Controller (deposits / withdrawals)
// ------------------------------------------------------------
//   Master-class rewrite. Guarantees:
//     • Identity resolved through ONE resolver (no req.user.id drift).
//     • Admin-only guard: req.user.is_admin / role checked once.
//     • Pagination clamped via shared helper.
//     • Listings dedup ledger↔transactions by reference (unchanged,
//       but searchClause now references the ranked CTE safely).
//     • Approve = atomic claim (pending→processing) → credit →
//       finalize (successful). On ANY failure the claim is rolled
//       back to pending so the admin can retry.
//     • Reject-withdrawal refund is idempotent (REVERSAL- ref) and
//       audited. If credit fails, rejection is aborted — funds are
//       never silently lost.
//     • Every response shape documented inline.
// ------------------------------------------------------------
// Data model notes (from DB inspection):
//   • Deposits live in wallet_ledger (DEPOSIT/WALLET_TOPUP/…) and
//     approved ones are mirrored to transactions (WALLET_TOPUP, CREDIT).
//   • Withdrawals live in wallet_ledger (WITHDRAWAL/PAYOUT/…) and
//     are mirrored to transactions (WALLET_WITHDRAWAL, DEBIT).
//   • DB stores status UPPERCASE; we lowercase before returning.
// ============================================================

import { query } from '../config/database.js';
import { creditWallet } from '../services/wallet.service.js';
import { claimBankRef, releaseBankRef } from '../services/admin.service.js'; // shared unique bank-ref registry (also used by manual fund)

/* ============================================================
   ⭐ SHARED CONSTANTS + HELPERS
   ============================================================ */
const DEPOSIT_LEDGER_TYPES  = ['DEPOSIT', 'WALLET_TOPUP', 'TOPUP', 'FUNDING', 'CREDIT'];
const DEPOSIT_TXN_TYPES     = ['WALLET_TOPUP', 'DEPOSIT', 'TOPUP', 'FUNDING'];

const WITHDRAWAL_LEDGER_TYPES = ['WITHDRAWAL', 'PAYOUT', 'WITHDRAW', 'WALLET_WITHDRAWAL'];
const WITHDRAWAL_TXN_TYPES    = ['WALLET_WITHDRAWAL', 'WITHDRAWAL', 'PAYOUT', 'WITHDRAW'];

const lower = (s) => String(s || '').toLowerCase();

/* ⭐ One resolver for admin identity */
function resolveUserId(req) {
  return req.user?._id || req.user?.id || req.user?.userId || null;
}

/* ⭐ Admin gate — call once per handler. Returns userId or null. */
function requireAdmin(req) {
  const userId = resolveUserId(req);
  if (!userId) return null;
  const role = String(req.user?.role || '').toLowerCase();
  const isAdmin = req.user?.is_admin === true || role === 'admin' || role === 'superadmin';
  return isAdmin ? userId : null;
}

/* ⭐ Pagination clamp — admin lists may be larger, capped at 1000 */
function clampPagination(rawLimit, rawOffset, { def = 500, max = 1000 } = {}) {
  const limit  = Math.min(Math.max(parseInt(rawLimit, 10) || def, 1), max);
  const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);
  return { limit, offset };
}

function shapeDeposit(r) {
  return {
    ...r,
    amount:         Number(r.amount || 0),
    balance_before: Number(r.balance_before || 0),
    balance_after:  Number(r.balance_after  || 0),
    status:         lower(r.status || 'pending'),
    bank_name:      r.metadata?.bank_name      || 'Moniepoint MFB',
    account_number: r.metadata?.account_number || '6034037129',
    account_name:   r.metadata?.account_name   || 'Umar Mannir Abubakar',
  };
}

function shapeWithdrawal(r) {
  return {
    ...r,
    amount:         Number(r.amount || 0),
    balance_before: Number(r.balance_before || 0),
    balance_after:  Number(r.balance_after  || 0),
    status:         lower(r.status || 'pending'),
    bank_name:      r.metadata?.bank_name      || 'Moniepoint MFB',
    account_number: r.metadata?.account_number || '6034037129',
    account_name:   r.metadata?.account_name   || 'Umar Mannir Abubakar',
  };
}

/* ⭐ Build the shared union SQL for deposits/withdrawals.
   `directionFilter` = "'CREDIT'" | "'DEBIT'". */
function buildUnionSql({ ledgerTypesIdx, txnTypesIdx, directionFilter }) {
  const ledgerSql = `
    SELECT
      l.id, l.user_id, l.wallet_id, l.reference,
      l.type, l.direction, l.amount,
      l.balance_before, l.balance_after,
      l.description, l.created_at, l.updated_at,
      UPPER(COALESCE(l.status, 'PENDING')) AS status,
      l.metadata,
      u.name  AS user_name, u.email AS user_email,
      'wallet_ledger'::text AS _source
    FROM wallet_ledger l
    LEFT JOIN users u ON u.id = l.user_id
    WHERE UPPER(l.type) = ANY($${ledgerTypesIdx}::text[])
  `;
  const txnSql = `
    SELECT
      t.id, t.user_id, NULL::int AS wallet_id, t.reference,
      t.type, t.direction, t.amount,
      NULL::numeric AS balance_before, NULL::numeric AS balance_after,
      t.description, t.created_at, t.updated_at,
      UPPER(COALESCE(t.status, 'PENDING')) AS status,
      t.metadata,
      u.name  AS user_name, u.email AS user_email,
      'transactions'::text AS _source
    FROM transactions t
    LEFT JOIN users u ON u.id = t.user_id
    WHERE UPPER(t.type) = ANY($${txnTypesIdx}::text[])
      AND UPPER(COALESCE(t.direction, ${directionFilter})) = ${directionFilter}
  `;
  return `
    WITH combined AS (
      ${ledgerSql}
      UNION ALL
      ${txnSql}
    ),
    ranked AS (
      SELECT *,
             ROW_NUMBER() OVER (
               PARTITION BY reference
               ORDER BY (CASE WHEN _source = 'wallet_ledger' THEN 0 ELSE 1 END),
                        created_at DESC
             ) AS rn
        FROM combined
    )
    SELECT *
      FROM ranked
     WHERE rn = 1
  `;
}

/* ============================================================
   DEPOSITS — LIST
   GET /wallet/admin/deposits/all
   ------------------------------------------------------------
   200 { success: true, data: [...], meta: { count, limit, offset } }
   401 { success: false, message: 'Unauthorized' }
   403 { success: false, message: 'Admin only' }
   ============================================================ */
export async function getDeposits(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    const { limit, offset } = clampPagination(req.query.limit, req.query.offset);
    const search = String(req.query.search || '').trim();

    const params = [DEPOSIT_LEDGER_TYPES, DEPOSIT_TXN_TYPES];
    let base = buildUnionSql({ ledgerTypesIdx: 1, txnTypesIdx: 2, directionFilter: "'CREDIT'" });
    let where = '';

    if (search) {
      params.push(`%${search}%`);
      const i = params.length;
      where = `AND (user_name ILIKE $${i} OR user_email ILIKE $${i} OR reference ILIKE $${i})`;
    }

    params.push(limit, offset);
    const limitIdx  = params.length - 1;
    const offsetIdx = params.length;

    const sql = `
      ${base}
      ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const { rows } = await query(sql, params);

    return res.json({
      success: true,
      data: rows.map(shapeDeposit),
      meta: { count: rows.length, limit, offset },
    });
  } catch (err) {
    console.error('[walletAdmin.getDeposits]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch deposits.' });
  }
}

/* ============================================================
   DEPOSIT — SINGLE
   GET /wallet/admin/deposit/:id
   ============================================================ */
export async function getDeposit(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) return res.status(401).json({ success: false, message: 'Unauthorized' });

  try {
    let { rows } = await query(
      `SELECT l.*, u.name AS user_name, u.email AS user_email
         FROM wallet_ledger l
         LEFT JOIN users u ON u.id = l.user_id
        WHERE l.id = $1 LIMIT 1`,
      [req.params.id]
    );

    if (!rows[0]) {
      ({ rows } = await query(
        `SELECT t.*, u.name AS user_name, u.email AS user_email
           FROM transactions t
           LEFT JOIN users u ON u.id = t.user_id
          WHERE t.id = $1 LIMIT 1`,
        [req.params.id]
      ));
    }

    if (!rows[0]) {
      return res.status(404).json({ success: false, message: 'Deposit not found' });
    }
    return res.json({ success: true, data: shapeDeposit(rows[0]) });
  } catch (err) {
    console.error('[walletAdmin.getDeposit]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch deposit.' });
  }
}

/* ============================================================
   DEPOSIT — APPROVE
   POST /wallet/admin/deposit/:id/approve
   ------------------------------------------------------------
   Flow (wallet_ledger path):
     1. Atomic claim: pending → processing (returns row).
     2. creditWallet() (throws on failure).
     3. Finalize: processing → successful + audit.
     4. On ANY error in 2–3: roll claim back to pending.
   ============================================================ */
export async function approveDeposit(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) return res.status(401).json({ success: false, message: 'Unauthorized' });

  const bankRef = String(req.body?.transaction_reference || '').trim();
  const approvalNotes = String(req.body?.approval_notes || '').trim();

  if (!bankRef)           return res.status(422).json({ success: false, message: 'Bank reference is required' });
  if (bankRef.length < 4) return res.status(422).json({ success: false, message: 'Reference too short' });

  /* ⭐ UNIQUE BANK REFERENCE GUARD — runs BEFORE any wallet movement.
     Same registry as manual fund: a ref used anywhere (manual fund, another deposit) is refused.
     Atomic at DB level, so two admins approving at once cannot both pass. */
  try {
    await claimBankRef({ bankRef, userId: null, reference: String(req.params.id), source: 'deposit-approval', adminId });
  } catch (e) {
    if (e.code === 'DUPLICATE_REFERENCE') {
      return res.status(409).json({
        success: false,
        message: 'This bank reference has already been used. Duplicate funding blocked.',
        code: 'DUPLICATE_REFERENCE',
      });
    }
    console.error('[walletAdmin.approveDeposit] ref guard failed:', e);
    return res.status(e.status || 500).json({ success: false, message: e.message || 'Could not verify reference' });
  }

  try {
    /* ---- wallet_ledger path (atomic claim) ---- */
    const { rows: claimed } = await query(
      `UPDATE wallet_ledger
          SET status     = 'processing',
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'claimed_at', NOW()::text,
                                 'claimed_by', $2::text,
                                 'bank_ref',   $3::text
                               ),
              updated_at = NOW()
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND LOWER(COALESCE(status, 'pending')) = 'pending'
        RETURNING id, user_id, wallet_id, amount, reference`,
      [req.params.id, adminId, bankRef, DEPOSIT_LEDGER_TYPES]
    );

    const dep = claimed[0];

    if (dep) {
      const result = await creditWallet({
        userId:      dep.user_id,
        amount:      Number(dep.amount),
        reference:   dep.reference,
        type:        'WALLET_TOPUP',
        description: approvalNotes || `Deposit approved — bank ref ${bankRef}`,
      });

      await query(
        `UPDATE wallet_ledger
            SET status        = 'successful',
                balance_after = $2,
                metadata      = COALESCE(metadata, '{}'::jsonb)
                                 || jsonb_build_object(
                                      'approved_at',     NOW()::text,
                                      'approved_by',     $3::text,
                                      'bank_reference',  $4::text,
                                      'topup_reference', $4::text
                                    ),
                updated_at    = NOW()
          WHERE id = $1`,
        [dep.id, result.after, adminId, dep.reference]
      );

      await query(
        `INSERT INTO money_audit_log
           (event_type, user_id, wallet_id, reference, amount,
            balance_before, balance_after, actor, source, details)
         VALUES ('deposit_approved', $1, $2, $3, $4, $5, $6, $7, 'admin', $8::jsonb)`,
        [
          dep.user_id, dep.wallet_id, dep.reference, Number(dep.amount),
          result.before, result.after,
          String(adminId),
          JSON.stringify({ bank_reference: bankRef, notes: approvalNotes }),
        ]
      );

      return res.json({
        success: true,
        message: 'Deposit approved and wallet credited',
        data: {
          deposit: {
            id:            dep.id,
            reference:     dep.reference,
            amount:        Number(dep.amount),
            status:        'successful',
            balance_after: result.after,
            updated_at:    new Date().toISOString(),
          },
        },
      });
    }

    /* ---- transactions fallback ---- */
    const { rows: txnRows } = await query(
      `UPDATE transactions
          SET status     = 'SUCCESS',
              updated_at = NOW(),
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'approved_at', NOW()::text,
                                 'approved_by', $2::text,
                                 'bank_ref',    $3::text
                               )
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PROCESSING')
        RETURNING id, user_id, amount, reference, status`,
      [req.params.id, adminId, bankRef, DEPOSIT_TXN_TYPES]
    );

    const txn = txnRows[0];
    if (!txn) {
      const { rows: existing } = await query(
        `SELECT status FROM wallet_ledger WHERE id = $1
         UNION ALL
         SELECT status FROM transactions WHERE id = $1
         LIMIT 1`,
        [req.params.id]
      );
      await releaseBankRef(bankRef);   // nothing was approved -> give the reference back
      if (!existing[0]) {
        return res.status(404).json({ success: false, message: 'Deposit not found' });
      }
      return res.status(409).json({
        success: false,
        message: `Cannot approve — deposit is ${lower(existing[0].status)}`,
        code:    lower(existing[0].status) === 'successful' ? 'ALREADY_APPROVED' : 'IN_FLIGHT',
      });
    }

    return res.json({
      success: true,
      message: 'Deposit approved',
      data: {
        deposit: {
          id:         txn.id,
          reference:  txn.reference,
          amount:     Number(txn.amount),
          status:     'successful',
          updated_at: new Date().toISOString(),
        },
      },
    });
  } catch (err) {
    console.error('[walletAdmin.approveDeposit]', err);

    await releaseBankRef(bankRef);   // approval failed -> admin may retry with the same reference

    /* ⭐ Roll the claim back so the admin can retry */
    try {
      await query(
        `UPDATE wallet_ledger SET status = 'pending', updated_at = NOW()
          WHERE id = $1 AND status = 'processing'`,
        [req.params.id]
      );
    } catch (rollbackErr) {
      console.error('[walletAdmin.approveDeposit] rollback failed:', rollbackErr.message);
    }

    return res.status(500).json({ success: false, message: err.message || 'Approval failed' });
  }
}

/* ============================================================
   DEPOSIT — REJECT
   POST /wallet/admin/deposit/:id/reject
   ============================================================ */
export async function rejectDeposit(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) return res.status(401).json({ success: false, message: 'Unauthorized' });

  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5) {
    return res.status(422).json({ success: false, message: 'Reason (min 5 chars) required' });
  }

  try {
    const { rows: claimed } = await query(
      `UPDATE wallet_ledger
          SET status     = 'rejected',
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'rejected_at', NOW()::text,
                                 'rejected_by', $2::text,
                                 'reason',      $3::text
                               ),
              updated_at = NOW()
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND LOWER(COALESCE(status, 'pending')) = 'pending'
        RETURNING id, user_id, wallet_id, amount, reference`,
      [req.params.id, adminId, reason, DEPOSIT_LEDGER_TYPES]
    );

    const dep = claimed[0];
    if (dep) {
      await query(
        `INSERT INTO money_audit_log
           (event_type, user_id, wallet_id, reference, amount, actor, source, details)
         VALUES ('deposit_rejected', $1, $2, $3, $4, $5, 'admin', $6::jsonb)`,
        [dep.user_id, dep.wallet_id, dep.reference, Number(dep.amount), String(adminId), JSON.stringify({ reason })]
      );

      return res.json({
        success: true,
        message: 'Deposit rejected',
        data: { deposit: { id: dep.id, reference: dep.reference, amount: Number(dep.amount), status: 'rejected', reason } },
      });
    }

    /* Fallback: transactions */
    const { rows: txnRows } = await query(
      `UPDATE transactions
          SET status     = 'FAILED',
              updated_at = NOW(),
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'rejected_at', NOW()::text,
                                 'rejected_by', $2::text,
                                 'reason',      $3::text
                               )
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PROCESSING')
        RETURNING id, user_id, amount, reference`,
      [req.params.id, adminId, reason, DEPOSIT_TXN_TYPES]
    );

    if (!txnRows[0]) {
      return res.status(409).json({ success: false, message: 'Deposit already settled or not found' });
    }

    return res.json({
      success: true,
      message: 'Deposit rejected',
      data: { deposit: { id: txnRows[0].id, reference: txnRows[0].reference, amount: Number(txnRows[0].amount), status: 'rejected', reason } },
    });
  } catch (err) {
    console.error('[walletAdmin.rejectDeposit]', err);
    return res.status(500).json({ success: false, message: 'Rejection failed.' });
  }
}

/* ============================================================
   WITHDRAWALS — LIST
   GET /wallet/admin/withdrawals/all
   ============================================================ */
export async function getWithdrawals(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) return res.status(401).json({ success: false, message: 'Unauthorized' });

  try {
    const { limit, offset } = clampPagination(req.query.limit, req.query.offset);
    const search = String(req.query.search || '').trim();

    const params = [WITHDRAWAL_LEDGER_TYPES, WITHDRAWAL_TXN_TYPES];
    let base = buildUnionSql({ ledgerTypesIdx: 1, txnTypesIdx: 2, directionFilter: "'DEBIT'" });
    let where = '';

    if (search) {
      params.push(`%${search}%`);
      const i = params.length;
      where = `AND (user_name ILIKE $${i} OR user_email ILIKE $${i} OR reference ILIKE $${i})`;
    }

    params.push(limit, offset);
    const limitIdx  = params.length - 1;
    const offsetIdx = params.length;

    const sql = `
      ${base}
      ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const { rows } = await query(sql, params);

    return res.json({
      success: true,
      data: rows.map(shapeWithdrawal),
      meta: { count: rows.length, limit, offset },
    });
  } catch (err) {
    console.error('[walletAdmin.getWithdrawals]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch withdrawals.' });
  }
}

/* ============================================================
   WITHDRAWAL — SINGLE
   GET /wallet/admin/withdrawal/:id
   ============================================================ */
export async function getWithdrawal(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) return res.status(401).json({ success: false, message: 'Unauthorized' });

  try {
    let { rows } = await query(
      `SELECT l.*, u.name AS user_name, u.email AS user_email
         FROM wallet_ledger l
         LEFT JOIN users u ON u.id = l.user_id
        WHERE l.id = $1 LIMIT 1`,
      [req.params.id]
    );

    if (!rows[0]) {
      ({ rows } = await query(
        `SELECT t.*, u.name AS user_name, u.email AS user_email
           FROM transactions t
           LEFT JOIN users u ON u.id = t.user_id
          WHERE t.id = $1 LIMIT 1`,
        [req.params.id]
      ));
    }

    if (!rows[0]) {
      return res.status(404).json({ success: false, message: 'Withdrawal not found' });
    }
    return res.json({ success: true, data: shapeWithdrawal(rows[0]) });
  } catch (err) {
    console.error('[walletAdmin.getWithdrawal]', err);
    return res.status(500).json({ success: false, message: 'Could not fetch withdrawal.' });
  }
}

/* ============================================================
   WITHDRAWAL — APPROVE
   POST /wallet/admin/withdrawal/:id/approve
   ------------------------------------------------------------
   Funds are already held (debited at request time), so approval
   is a pure status transition + audit. No wallet movement.
   ============================================================ */
export async function approveWithdrawal(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) return res.status(401).json({ success: false, message: 'Unauthorized' });

  const ref = String(req.body?.transaction_reference || '').trim();
  if (!ref) {
    return res.status(422).json({ success: false, message: 'Transaction reference required' });
  }

  try {
    const { rows: claimed } = await query(
      `UPDATE wallet_ledger
          SET status     = 'successful',
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'approved_at',    NOW()::text,
                                 'approved_by',    $2::text,
                                 'bank_reference', $3::text
                               ),
              updated_at = NOW()
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND LOWER(COALESCE(status, 'pending')) = 'pending'
        RETURNING id, user_id, reference, amount`,
      [req.params.id, adminId, ref, WITHDRAWAL_LEDGER_TYPES]
    );

    const w = claimed[0];
    if (w) {
      await query(
        `INSERT INTO money_audit_log
           (event_type, user_id, reference, amount, actor, source, details)
         VALUES ('debit', $1, $2, $3, $4, 'admin', $5::jsonb)`,
        [w.user_id, w.reference, Number(w.amount), String(adminId), JSON.stringify({ action: 'withdrawal_approved', bank_reference: ref })]
      );

      return res.json({
        success: true,
        message: 'Withdrawal approved',
        data: { withdrawal: { id: w.id, status: 'successful', reference: ref } },
      });
    }

    /* Fallback: transactions */
    const { rows: txnRows } = await query(
      `UPDATE transactions
          SET status     = 'SUCCESS',
              updated_at = NOW(),
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'approved_at',    NOW()::text,
                                 'approved_by',    $2::text,
                                 'bank_reference', $3::text
                               )
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PROCESSING')
        RETURNING id, user_id, reference, amount`,
      [req.params.id, adminId, ref, WITHDRAWAL_TXN_TYPES]
    );

    if (!txnRows[0]) {
      return res.status(409).json({ success: false, message: 'Already settled or not found' });
    }

    return res.json({
      success: true,
      message: 'Withdrawal approved',
      data: { withdrawal: { id: txnRows[0].id, status: 'successful', reference: ref } },
    });
  } catch (err) {
    console.error('[walletAdmin.approveWithdrawal]', err);
    return res.status(500).json({ success: false, message: 'Approval failed.' });
  }
}

/* ============================================================
   WITHDRAWAL — REJECT
   POST /wallet/admin/withdrawal/:id/reject
   ------------------------------------------------------------
   ⭐ Funds are held; we MUST refund. Refund is idempotent via
   `REVERSAL-<reference>` and gated so we never double-refund.
   If refund fails, we abort the rejection (status stays pending)
   so an admin can retry — money is never silently lost.
   ============================================================ */
export async function rejectWithdrawal(req, res) {
  const adminId = requireAdmin(req);
  if (!adminId) return res.status(401).json({ success: false, message: 'Unauthorized' });

  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5) {
    return res.status(422).json({ success: false, message: 'Reason (min 5 chars) required' });
  }

  try {
    /* ---- wallet_ledger path ---- */
    const { rows: claimed } = await query(
      `UPDATE wallet_ledger
          SET status     = 'rejected',
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'rejected_at', NOW()::text,
                                 'rejected_by', $2::text,
                                 'reason',      $3::text
                               ),
              updated_at = NOW()
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND LOWER(COALESCE(status, 'pending')) = 'pending'
        RETURNING id, user_id, wallet_id, reference, amount`,
      [req.params.id, adminId, reason, WITHDRAWAL_LEDGER_TYPES]
    );

    const w = claimed[0];
    if (w) {
      /* ⭐ Refund first — abort rejection if it fails. */
      try {
        await creditWallet({
          userId:      w.user_id,
          amount:      Number(w.amount),
          reference:   `REVERSAL-${w.reference}`,
          type:        'WALLET_REFUND',
          description: `Withdrawal rejected — ${reason}`,
        });
      } catch (creditErr) {
        console.error('[walletAdmin.rejectWithdrawal] refund failed — reverting claim:', creditErr);
        /* Revert the status change so the admin can retry */
        await query(
          `UPDATE wallet_ledger
              SET status = 'pending', updated_at = NOW()
            WHERE id = $1 AND status = 'rejected'`,
          [w.id]
        ).catch((e) => console.error('[walletAdmin.rejectWithdrawal] revert failed:', e.message));

        return res.status(500).json({
          success: false,
          message: 'Rejection aborted — refund failed. Try again.',
          code:    'REFUND_FAILED',
        });
      }

      await query(
        `INSERT INTO money_audit_log
           (event_type, user_id, reference, amount, actor, source, details)
         VALUES ('refund', $1, $2, $3, $4, 'admin', $5::jsonb)`,
        [w.user_id, w.reference, Number(w.amount), String(adminId), JSON.stringify({ action: 'withdrawal_rejected', reason })]
      );

      return res.json({
        success: true,
        message: 'Withdrawal rejected and funds returned',
        data: { withdrawal: { id: w.id, status: 'rejected', reason } },
      });
    }

    /* ---- transactions fallback ---- */
    const { rows: txnRows } = await query(
      `UPDATE transactions
          SET status     = 'FAILED',
              updated_at = NOW(),
              metadata   = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object(
                                 'rejected_at', NOW()::text,
                                 'rejected_by', $2::text,
                                 'reason',      $3::text
                               )
        WHERE id = $1
          AND UPPER(type) = ANY($4::text[])
          AND UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PROCESSING')
        RETURNING id, user_id, amount, reference`,
      [req.params.id, adminId, reason, WITHDRAWAL_TXN_TYPES]
    );

    if (!txnRows[0]) {
      return res.status(409).json({ success: false, message: 'Already settled or not found' });
    }

    /* ⭐ Refund first — abort if it fails. */
    try {
      await creditWallet({
        userId:      txnRows[0].user_id,
        amount:      Number(txnRows[0].amount),
        reference:   `REVERSAL-${txnRows[0].reference}`,
        type:        'WALLET_REFUND',
        description: `Withdrawal rejected — ${reason}`,
      });
    } catch (creditErr) {
      console.error('[walletAdmin.rejectWithdrawal] refund failed — reverting claim:', creditErr);
      await query(
        `UPDATE transactions
            SET status = 'PENDING', updated_at = NOW()
          WHERE id = $1 AND status = 'FAILED'`,
        [txnRows[0].id]
      ).catch((e) => console.error('[walletAdmin.rejectWithdrawal] revert failed:', e.message));

      return res.status(500).json({
        success: false,
        message: 'Rejection aborted — refund failed. Try again.',
        code:    'REFUND_FAILED',
      });
    }

    return res.json({
      success: true,
      message: 'Withdrawal rejected and funds returned',
      data: { withdrawal: { id: txnRows[0].id, status: 'rejected', reason } },
    });
  } catch (err) {
    console.error('[walletAdmin.rejectWithdrawal]', err);
    return res.status(500).json({ success: false, message: 'Rejection failed.' });
  }
}