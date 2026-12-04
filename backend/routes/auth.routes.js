// routes/auth.routes.js
import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  register, login, setPin, verifyPin, getMe,
  forgotPassword, verifyResetToken, resetPassword,
  changePassword, pinStatus, pinLogout, logout,
  webauthnRegisterBegin, webauthnRegisterVerify,
  webauthnLoginBegin, webauthnLoginVerify,
} from '../controllers/auth.controller.js';

const router = Router();

/* ── Public ───────────────────────────────────────────── */
router.post('/register',            asyncHandler(register));
router.post('/login',               asyncHandler(login));
router.post('/forgot-password',     asyncHandler(forgotPassword));
router.post('/verify-reset-token',  asyncHandler(verifyResetToken));
router.post('/reset-password',      asyncHandler(resetPassword));

/* ── WebAuthn Login (PUBLIC — no JWT) ─────────────────── */
router.post('/webauthn/login/begin',  asyncHandler(webauthnLoginBegin));
router.post('/webauthn/login/verify', asyncHandler(webauthnLoginVerify));

/* ── Authenticated ────────────────────────────────────── */
router.get ('/me',                  authenticate, asyncHandler(getMe));
router.post('/set-pin',             authenticate, asyncHandler(setPin));
router.post('/verify-pin',          authenticate, asyncHandler(verifyPin));
router.post('/change-password',     authenticate, asyncHandler(changePassword));
router.get ('/pin-status',          authenticate, asyncHandler(pinStatus));
router.post('/pin-logout',          authenticate, asyncHandler(pinLogout));
router.post('/logout',              authenticate, asyncHandler(logout));

/* ── WebAuthn Registration (requires auth) ────────────── */
router.post('/webauthn/register/begin',  authenticate, asyncHandler(webauthnRegisterBegin));
router.post('/webauthn/register/verify', authenticate, asyncHandler(webauthnRegisterVerify));

export default router;