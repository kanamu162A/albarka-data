import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as ctrl from '../controllers/transaction.controller.js';

const router = Router();

router.post('/webhooks/transactions', asyncHandler(ctrl.transactionWebhook));

router.use(authenticate);

router.get('/me',                 asyncHandler(ctrl.getMyTransactions));
router.get('/me/:id',             asyncHandler(ctrl.getMyTransaction));
router.get('/recent-recipients',  asyncHandler(ctrl.getRecentRecipients));

export default router;