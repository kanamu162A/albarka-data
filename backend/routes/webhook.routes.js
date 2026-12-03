import express from 'express';
import {
  datashopWebhook,
  datashopWebhookHealth,
} from '../controllers/webhook.controller.js';

const router = express.Router();

router.post('/datashop', datashopWebhook);
router.get('/datashop', datashopWebhookHealth);

export default router;