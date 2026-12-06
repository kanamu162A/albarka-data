// backend/routes/adminPush.routes.js
import express from 'express';
import { getPublicKey, saveSub, notifyAdmins } from '../services/adminPush.service.js';

// Pass the SAME admin-auth middleware(s) that admin.routes.js uses
export default function adminPushRoutes(...adminAuth) {
  const r = express.Router();
  r.get('/push/key', ...adminAuth, (req, res) => res.json({ success: true, publicKey: getPublicKey() }));
  r.post('/push/subscribe', ...adminAuth, async (req, res) => {
    const sub = req.body?.subscription;
    if (!sub?.endpoint) return res.status(400).json({ success: false, message: 'bad subscription' });
    await saveSub(req.user?.id, sub, req.body?.ua);
    res.json({ success: true });
  });
  r.post('/push/test', ...adminAuth, async (req, res) => {
    await notifyAdmins({ title: '✅ Test alert', body: 'Background alerts are working.' });
    res.json({ success: true });
  });
  return r;
}