import express from 'express';
import * as adminController from '../controllers/admin.controller.js';
import * as adminExtra      from '../controllers/admin.extra.controller.js';
import * as adminPricing    from '../controllers/adminPricing.controller.js';
import { authenticate }     from '../middleware/auth.middleware.js';
import { requireAdmin }     from '../middleware/admin.middleware.js';

const router = express.Router();

router.use(authenticate);
router.use(requireAdmin);

router.get('/dashboard',          adminController.getDashboard);
router.get('/analytics',          adminExtra.getAnalytics);

router.get('/users',              adminController.getUsers);
router.get('/users/:id',          adminController.getUser);
router.get('/users/:id/overview',   adminExtra.getUserOverview);
router.patch('/users/:id/profile',  adminExtra.updateUserProfile);
router.patch('/users/:id/role',   adminController.updateUserRole);

router.get('/transactions',            adminController.getTransactions);
router.get('/transactions/archived',   adminController.listArchivedTransactions);
router.post('/transactions/archive',   adminController.triggerArchive);
router.get('/transaction/:id',         adminController.getTransaction);

router.get('/stats',              adminController.getStats);

router.get('/datashop/wallet',    adminController.getDatashopWallet);

router.post('/wallet/fund',       adminController.manualFund);
router.post('/wallet/debit',      adminController.manualDebit);
router.get ('/wallet/lookup',     adminController.lookupUser);
router.get ('/wallet/drift',      adminController.listWalletDrift);

router.get ('/actions',           adminController.listActions);
router.get ('/actions/stats',     adminController.fundingStats);

router.get ('/mismatches',             adminController.listMismatches);
router.post('/mismatches/:id/resolve', adminController.resolveMismatch);

router.get  ('/data-plans',         adminPricing.listDataPlans);
router.patch('/data-plans/:planId', adminPricing.updateDataPlan);
router.post ('/data-plans/bulk',    adminPricing.bulkUpdatePrices);

export default router;