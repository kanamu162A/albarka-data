// controllers/admin.extra.controller.js
// ============================================================
// Analytics + user overview (with balances) + edit user.
// Needs: npm i bcryptjs
// ============================================================
import bcrypt from 'bcryptjs';
import { query } from '../config/database.js';

const TZ = 'Africa/Lagos';
const RANK = { user: 0, admin: 1, super_admin: 2, owner: 3 };

// Balance comes from a column OR metadata. to_jsonb() avoids an SQL
// error if the column does not exist. Missing values stay NULL.
const TX_FIELDS = `
  t.id, t.user_id, t.reference, t.type, t.service, t.direction, t.network,
  t.amount, t.status, t.description, t.metadata, t.created_at,
  COALESCE(to_jsonb(t)->>'balance_before', t.metadata->>'balance_before', t.metadata->>'balanceBefore') AS balance_before,
  COALESCE(to_jsonb(t)->>'balance_after',  t.metadata->>'balance_after',  t.metadata->>'balanceAfter')  AS balance_after`;

const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const shapeTx = (t) => ({
  ...t,
  amount: Number(t.amount || 0),
  balance_before: num(t.balance_before),
  balance_after: num(t.balance_after),
});
const validId = (id) => /^\d{1,9}$/.test(String(id));
const fail = (res, code, message) => res.status(code).json({ success: false, message });

/* ============================================================
   GET /api/v1/admin/analytics?range=30m|1h|2h|1d|7d|30d|all
   Every figure is calculated by the database over ALL rows.
   ============================================================ */
const OK = `('success','successful','completed','complete','approved','paid','credited','done','settled','confirmed','verified','captured')`;
const BAD = `('failed','failure','rejected','declined','cancelled','canceled','error','reversed','expired')`;
const NUMERIC = `'^-?[0-9]+([.][0-9]+)?$'`;
const asNum = (expr) => `(CASE WHEN ${expr} ~ ${NUMERIC} THEN (${expr})::numeric END)`;
const kindOf = (text) => `CASE
  WHEN ${text} ~ 'manual[ _-]?(fund|credit)|admin[ _-]?credit' THEN 'manual_fund'
  WHEN ${text} ~ 'manual[ _-]?debit|admin[ _-]?debit' THEN 'manual_debit'
  WHEN ${text} ~ 'refund|reversal' THEN 'refund'
  WHEN ${text} ~ 'electric|nepa|disco|prepaid|postpaid|meter' THEN 'electricity'
  WHEN ${text} ~ 'airtime|recharge' THEN 'airtime'
  WHEN ${text} ~ '\\ydata|bundle' THEN 'data'
  WHEN ${text} ~ 'cable|dstv|gotv|startimes|\\ytv\\y' THEN 'cable'
  WHEN ${text} ~ '\\yexam|waec|neco' THEN 'exam'
  WHEN ${text} ~ 'transfer' THEN 'transfer'
  WHEN ${text} ~ 'withdraw|payout' THEN 'withdrawal'
  WHEN ${text} ~ 'deposit|topup|wallet[ _-]?fund|funding' THEN 'deposit'
END`;
const SALES = `('airtime','data','electricity','cable','exam')`;

export async function getAnalytics(req, res) {
  try {
    // [length in seconds, number of chart points]
    const RANGES = { '30m': [1800, 6], '1h': [3600, 6], '2h': [7200, 6], '1d': [86400, 6], '7d': [7 * 86400, 7], '30d': [30 * 86400, 30], all: [14 * 86400, 14] };
    const range = Object.hasOwn(RANGES, req.query.range) ? req.query.range : '1d';
    const [length, points] = RANGES[range];
    const size = length / points;

    const now = Date.now();
    const lagosMidnight = Math.floor((now + 3600000) / 86400000) * 86400000 - 3600000; // UTC+1
    const chartStart = ['30m', '1h', '2h'].includes(range) ? now - length * 1000
      : lagosMidnight - (range === '1d' ? 0 : (points - 1) * 86400000);
    const since = range === 'all' ? null : new Date(chartStart).toISOString();

    // service/type decide the kind first; the description is only a fallback
    const base = `WITH tx AS (
      SELECT t.user_id, t.created_at, COALESCE(t.amount,0) AS amt,
        COALESCE(
          ${kindOf(`LOWER(CONCAT_WS(' ', t.service, t.type))`)},
          ${kindOf(`LOWER(CONCAT_WS(' ', t.metadata->>'product_name', t.description))`)},
          CASE WHEN LOWER(COALESCE(t.type,'')) = 'vtu' THEN 'airtime' ELSE 'other' END) AS kind,
        CASE WHEN LOWER(t.status) IN ${OK} THEN 'success' WHEN LOWER(t.status) IN ${BAD} THEN 'failed' ELSE 'pending' END AS st,
        COALESCE(
          ${asNum(`to_jsonb(t)->>'profit'`)},
          ${asNum(`t.metadata->>'profit'`)},
          t.amount - COALESCE(${asNum(`to_jsonb(t)->>'cost_price'`)}, ${asNum(`t.metadata->>'cost_price'`)}),
          0) AS profit
      FROM transactions t
      WHERE ($1::timestamptz IS NULL OR t.created_at >= $1::timestamptz)
    )`;

    const [kindRows, chartRows, customerRows, recent] = await Promise.all([
      query(`${base} SELECT kind, st, COUNT(*)::int AS n, SUM(amt) AS amount, SUM(profit) AS profit FROM tx GROUP BY 1,2`, [since]),
      query(`${base} SELECT FLOOR((EXTRACT(EPOCH FROM created_at) - $2::numeric) / $3::numeric)::int AS i,
               SUM(amt) AS gross,
               SUM(amt) FILTER (WHERE st='success') AS success,
               SUM(profit) FILTER (WHERE st='success') AS profit
             FROM tx WHERE kind IN ${SALES} AND EXTRACT(EPOCH FROM created_at) >= $2::numeric GROUP BY 1`,
        [since, chartStart / 1000, size]),
      query(`${base} SELECT COALESCE(u.name, u.email, 'User ' || tx.user_id) AS name, COUNT(*)::int AS count, SUM(tx.amt) AS total
             FROM tx LEFT JOIN users u ON u.id = tx.user_id
             WHERE tx.st='success' AND tx.kind IN ${SALES}
             GROUP BY tx.user_id, u.name, u.email ORDER BY total DESC LIMIT 5`, [since]),
      query(`SELECT ${TX_FIELDS}, u.name AS user_name, u.email AS user_email
               FROM transactions t LEFT JOIN users u ON u.id = t.user_id
              ORDER BY t.created_at DESC LIMIT 8`),
    ]);

    const kinds = {};
    const sales = { success: 0, failed: 0, pending: 0, volume: 0, profit: 0, rate: 0 };
    for (const r of kindRows.rows) {
      const k = (kinds[r.kind] ||= { total: 0, success: 0, amount: 0 });
      k.total += r.n;
      if (r.st === 'success') { k.success += r.n; k.amount += Number(r.amount || 0); }
      if (['airtime', 'data', 'electricity', 'cable', 'exam'].includes(r.kind)) {
        sales[r.st] += r.n;
        if (r.st === 'success') { sales.volume += Number(r.amount || 0); sales.profit += Number(r.profit || 0); }
      }
    }
    const decided = sales.success + sales.failed;
    sales.rate = decided ? Math.round((sales.success / decided) * 1000) / 10 : 0;

    const byIndex = new Map(chartRows.rows.map((r) => [Math.min(r.i, points - 1), r]));
    const series = Array.from({ length: points }, (_, i) => {
      const r = byIndex.get(i) || {};
      return { start: new Date(chartStart + i * size * 1000).toISOString(), gross: Number(r.gross || 0), success: Number(r.success || 0), profit: Number(r.profit || 0) };
    });

    return res.json({
      success: true,
      data: {
        range, kinds, sales, series,
        customers: customerRows.rows.map((r) => ({ ...r, total: Number(r.total) })),
        recent: recent.rows.map(shapeTx),
      },
    });
  } catch (err) {
    console.error('[admin] getAnalytics:', err);
    return fail(res, 500, 'Could not fetch analytics.');
  }
}

/* ============================================================
   GET /api/v1/admin/users/:id/overview?limit=20&offset=0&status=
   ============================================================ */
export async function getUserOverview(req, res) {
  try {
    const { id } = req.params;
    if (!validId(id)) return fail(res, 422, 'Invalid user id.');
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 30);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const status = String(req.query.status || '').trim().toLowerCase();

    const params = [id];
    let filter = '';
    if (status) { params.push(status); filter = `AND LOWER(t.status) = $${params.length}`; }
    params.push(limit + 1, offset); // one extra row tells us if there is more

    const [user, wallet, summary, txs] = await Promise.all([
      // Explicit fields only: never send the password hash
      query(
        `SELECT id, name, email, phone, role, to_jsonb(u)->>'created_at' AS created_at
           FROM users u WHERE id = $1::int`, [id]),
      query(`SELECT balance, held_balance FROM wallets WHERE user_id = $1::int LIMIT 1`, [id]),
      query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE UPPER(status) IN ('SUCCESS','SUCCESSFUL','COMPLETED'))::int AS successful,
                COALESCE(SUM(amount) FILTER (WHERE UPPER(status) IN ('SUCCESS','SUCCESSFUL','COMPLETED') AND UPPER(COALESCE(direction,'')) <> 'CREDIT'), 0) AS spent
           FROM transactions WHERE user_id = $1::int`, [id]),
      query(
        `SELECT ${TX_FIELDS} FROM transactions t
          WHERE t.user_id = $1::int ${filter}
          ORDER BY t.created_at DESC, t.id DESC
          LIMIT $${params.length - 1} OFFSET $${params.length}`, params),
    ]);

    if (!user.rows[0]) return fail(res, 404, 'User not found.');
    const w = wallet.rows[0] || {};
    const s = summary.rows[0];

    return res.json({
      success: true,
      data: {
        user: user.rows[0],
        wallet: { balance: Number(w.balance || 0), held_balance: Number(w.held_balance || 0) },
        summary: { total: s.total, successful: s.successful, spent: Number(s.spent) },
        transactions: txs.rows.slice(0, limit).map(shapeTx),
        hasMore: txs.rows.length > limit,
      },
    });
  } catch (err) {
    console.error('[admin] getUserOverview:', err);
    return fail(res, 500, 'Could not fetch user.');
  }
}

/* ============================================================
   PATCH /api/v1/admin/users/:id/profile
   body: { email?, phone?, password? }
   ============================================================ */
export async function updateUserProfile(req, res) {
  try {
    const { id } = req.params;
    if (!validId(id)) return fail(res, 422, 'Invalid user id.');
    const adminId = req.user?.id || req.user?.userId || req.user?._id;
    if (!adminId) return fail(res, 401, 'Unauthorized');

    const [adminQ, targetQ] = await Promise.all([
      query(`SELECT id, role FROM users WHERE id = $1::int`, [adminId]),
      query(`SELECT to_jsonb(u) AS row FROM users u WHERE id = $1::int`, [id]),
    ]);
    const admin = adminQ.rows[0];
    const target = targetQ.rows[0]?.row;
    if (!target) return fail(res, 404, 'User not found.');

    // An admin may edit only accounts BELOW their rank (or their own).
    // The owner may edit everyone.
    const mine = RANK[String(admin?.role || '').toLowerCase()] ?? 0;
    const theirs = RANK[String(target.role || 'user').toLowerCase()] ?? 0;
    const self = String(adminId) === String(id);
    if (mine < RANK.admin || (!self && mine < RANK.owner && mine <= theirs)) {
      return fail(res, 403, 'You are not allowed to edit this account.');
    }

    const sets = [];
    const params = [];
    const changed = [];
    const set = (col, value, label) => {
      params.push(value);
      sets.push(`${col} = $${params.length}`);
      changed.push(label);
    };

    if (req.body?.email !== undefined) {
      const email = String(req.body.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 422, 'Enter a valid email.');
      const dup = await query(`SELECT 1 FROM users WHERE LOWER(email) = $1 AND id <> $2::int LIMIT 1`, [email, id]);
      if (dup.rows[0]) return fail(res, 409, 'Email is already used by another account.');
      set('email', email, 'email');
    }

    if (req.body?.phone !== undefined) {
      const phone = String(req.body.phone).replace(/[\s-]/g, '');
      if (!/^\+?\d{10,15}$/.test(phone)) return fail(res, 422, 'Enter a valid phone number.');
      const dup = await query(`SELECT 1 FROM users WHERE phone = $1 AND id <> $2::int LIMIT 1`, [phone, id]);
      if (dup.rows[0]) return fail(res, 409, 'Phone is already used by another account.');
      set('phone', phone, 'phone');
    }

    if (req.body?.password !== undefined) {
      const password = String(req.body.password);
      if (password.length < 8 || Buffer.byteLength(password) > 72) {
        return fail(res, 422, 'Password must be 8 to 72 characters.');
      }
      const col = ['password_hash', 'password'].find((c) => /^\$2[aby]\$/.test(target[c] || ''));
      if (!col) {
        return fail(res, 501, 'Password not changed: no bcrypt password column found for this user.');
      }
      const rounds = Math.max(bcrypt.getRounds(target[col]), 10);
      set(col, await bcrypt.hash(password, rounds), 'password');
    }

    if (!sets.length) return fail(res, 422, 'Nothing to update.');

    params.push(id);
    const { rows } = await query(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${params.length}::int
       RETURNING id, name, email, phone, role`,
      params
    );

    console.log(`[admin-audit] admin=${adminId} user=${id} changed=${changed.join(',')}`);
    return res.json({ success: true, message: `Updated: ${changed.join(', ')}`, data: { user: rows[0] } });
  } catch (err) {
    if (err.code === '23505') return fail(res, 409, 'Email or phone is already in use.');
    console.error('[admin] updateUserProfile:', err.message);
    return fail(res, 500, 'Could not update user.');
  }
}