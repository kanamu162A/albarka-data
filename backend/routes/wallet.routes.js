// routes/wallet.routes.js
import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as ctrl from '../controllers/wallet.controller.js';
import { notifyAdmins } from '../services/adminPush.service.js';   // PUSH

const router = Router();
router.use(authenticate);

/* PUSH: when a user's deposit request succeeds, buzz every admin phone (never blocks or breaks the request) */
function pushOnDeposit(req, res, next) {
  res.on('finish', () => {
    try {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const b = req.body || {};
        const amt = Number(b.amount);
        const who = req.user?.full_name || req.user?.name || [req.user?.first_name, req.user?.last_name].filter(Boolean).join(' ') || 'A customer';
        const money = Number.isFinite(amt) && amt > 0 ? '₦' + amt.toLocaleString('en-NG', { minimumFractionDigits: 2 }) : 'A deposit';
        notifyAdmins({
          title: `💰 Payment received · ${money}`,
          body: `${who} sent ${money} to Albarka Data. Tap to confirm and fund.`,
          tag: 'dep-' + Date.now(),
          data: { type: 'deposit', userId: req.user?.id }
        });
      }
    } catch (_) {}
  });
  next();
}

/* Balance + history */
router.get('/balance',            asyncHandler(ctrl.getBalance));
router.get('/ledger',             asyncHandler(ctrl.getLedger));
router.get('/transactions',       asyncHandler(ctrl.getTransactions));
router.get('/recent-recipients',  asyncHandler(ctrl.getRecentRecipients));

/* Deposit flow */
router.post('/deposit',                pushOnDeposit, asyncHandler(ctrl.createDeposit));
router.get ('/deposit/:id/status',     asyncHandler(ctrl.getDepositStatus));

/* Dev-only topup */
router.post('/topup',             asyncHandler(ctrl.topup));

export default router;