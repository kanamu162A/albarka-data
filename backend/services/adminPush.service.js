// backend/services/adminPush.service.js   (ESM, Postgres)   npm i web-push
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const webpush = require('web-push'); // CommonJS package: load safely from ESM

// db = your query function. Edit ONLY this import line to match config/database.js
// (it must give: query(text, params) -> { rows })
import * as database from '../config/database.js';
const query = (database.query) || ((t, p) => (database.pool || database.default).query(t, p));

let ready = false;
function init() {
  if (ready) return true;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) { console.warn('[push] VAPID keys missing - push disabled'); return false; }
  webpush.setVapidDetails(VAPID_SUBJECT || 'mailto:admin@albarkadata.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  ready = true; return true;
}

export async function ensurePushTable() {
  await query(`CREATE TABLE IF NOT EXISTS admin_push_subs (
    endpoint   TEXT PRIMARY KEY,
    sub        JSONB NOT NULL,
    admin_id   TEXT,
    ua         TEXT,
    created_at TIMESTAMPTZ DEFAULT now()
  )`);
}

export const getPublicKey = () => process.env.VAPID_PUBLIC_KEY || null;

export async function saveSub(adminId, sub, ua) {
  await query(
    `INSERT INTO admin_push_subs (endpoint, sub, admin_id, ua) VALUES ($1,$2,$3,$4)
     ON CONFLICT (endpoint) DO UPDATE SET sub=EXCLUDED.sub, admin_id=EXCLUDED.admin_id, ua=EXCLUDED.ua`,
    [sub.endpoint, JSON.stringify(sub), adminId ? String(adminId) : null, ua || null]);
}

// Call from anywhere a deposit / withdrawal / funding request is created. Never throws.
export async function notifyAdmins({ title, body, url = '/admin.html', tag, data = {} }) {
  try {
    if (!init()) return;
    const { rows } = await query('SELECT sub FROM admin_push_subs');
    const payload = JSON.stringify({ title, body, url, tag, data });
    await Promise.all(rows.map(async ({ sub }) => {
      try { await webpush.sendNotification(sub, payload, { TTL: 3600, urgency: 'high' }); }
      catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) await query('DELETE FROM admin_push_subs WHERE endpoint=$1', [sub.endpoint]).catch(() => {});
        else console.error('[push] send failed', e.statusCode || e.message);
      }
    }));
  } catch (e) { console.error('[push] notifyAdmins error:', e.message); }
}