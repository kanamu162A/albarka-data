// controllers/auth.controller.js

import jwt from 'jsonwebtoken';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';

import * as authService from '../services/auth.service.js';
import * as passwordReset from '../services/passwordReset.service.js';
import { query } from '../config/database.js';
import { success, error } from '../utils/response.js';
import { env } from '../env/env.js';
import {
  registerSchema,
  loginSchema,
  setPinSchema,
  verifyPinSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  validate,
} from '../utils/validation.js';

/* ════════════════════════════════════════════════════════════
   WEBAUTHN — config + in-memory challenge store
   ════════════════════════════════════════════════════════════ */
const RP_ID   = process.env.WEBAUTHN_RP_ID   || 'localhost';
const RP_NAME = process.env.WEBAUTHN_RP_NAME || 'Albarka Data';
const ORIGIN  = process.env.WEBAUTHN_ORIGIN  || 'http://localhost:3000';

const CHALLENGE_TTL = 5 * 60 * 1000;
const challengeStore = new Map(); // key: `${userId}:${type}` → { challenge, expires }

function setChallenge(userId, type, challenge) {
  challengeStore.set(`${userId}:${type}`, {
    challenge,
    expires: Date.now() + CHALLENGE_TTL,
  });
}

function takeChallenge(userId, type) {
  const key = `${userId}:${type}`;
  const entry = challengeStore.get(key);
  challengeStore.delete(key);
  if (!entry || entry.expires < Date.now()) return null;
  return entry.challenge;
}

/* ── helpers for the webauthn_credentials table ──────────── */
async function getCredentialsForUser(userId) {
  const { rows } = await query(
    `SELECT credential_id AS "credentialId",
            public_key    AS "publicKey",
            counter,
            transports
       FROM webauthn_credentials
      WHERE user_id = $1
      ORDER BY created_at DESC`,
    [userId]
  );
  return rows;
}

async function findCredential(userId, credentialId) {
  const { rows } = await query(
    `SELECT credential_id AS "credentialId",
            public_key    AS "publicKey",
            counter,
            transports
       FROM webauthn_credentials
      WHERE user_id = $1 AND credential_id = $2
      LIMIT 1`,
    [userId, credentialId]
  );
  return rows[0] || null;
}

async function saveCredential(userId, info) {
  await query(
    `INSERT INTO webauthn_credentials
       (user_id, credential_id, public_key, counter, transports, device_type, backed_up)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     ON CONFLICT (credential_id) DO UPDATE
       SET public_key  = EXCLUDED.public_key,
           counter     = EXCLUDED.counter,
           transports  = EXCLUDED.transports,
           device_type = EXCLUDED.device_type,
           backed_up   = EXCLUDED.backed_up,
           last_used_at = NOW()`,
    [
      userId,
      info.credentialId,
      info.publicKey,
      info.counter,
      JSON.stringify(info.transports || []),
      info.deviceType || null,
      info.backedUp || false,
    ]
  );
}

async function updateCredentialCounter(userId, credentialId, newCounter) {
  await query(
    `UPDATE webauthn_credentials
        SET counter = $1, last_used_at = NOW()
      WHERE user_id = $2 AND credential_id = $3`,
    [newCounter, userId, credentialId]
  );
}

function signToken(user) {
  const secret =
    env.JWT_SECRET ||
    process.env.JWT_SECRET ||
    process.env.JWT_KEY;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured.');
  }
  const expiresIn =
    env.JWT_EXPIRES_IN ||
    process.env.JWT_EXPIRES_IN ||
    '7d';
  return jwt.sign(
    { sub: user.id, id: user.id, email: user.email },
    secret,
    { expiresIn }
  );
}

/* ════════════════════════════════════════════════════════════
   REGISTER (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function register(req, res, next) {
  try {
    const v = validate(registerSchema, req.body);
    if (!v.ok) return error(res, v.message, 400, 'VALIDATION_ERROR');

    const result = await authService.register(v.data);
    if (!result.ok) return error(res, result.message, 400, result.code);

    return success(
      res,
      { token: result.token, user: result.user },
      'Registration successful',
      201
    );
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   LOGIN (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function login(req, res, next) {
  try {
    const v = validate(loginSchema, req.body);
    if (!v.ok) return error(res, v.message, 400, 'VALIDATION_ERROR');

    const result = await authService.login(v.data);

    if (!result.ok) {
      switch (result.code) {
        case 'USER_NOT_FOUND':
          return error(res, 'No account found with that email or phone number.', 404, 'USER_NOT_FOUND');
        case 'INVALID_CREDENTIALS':
          return error(res, 'Incorrect password. Please try again.', 401, 'INVALID_CREDENTIALS');
        case 'ACCOUNT_DISABLED':
          return error(res, 'Your account has been disabled. Contact support for help.', 403, 'ACCOUNT_DISABLED');
        default:
          return error(res, result.message || 'Login failed. Please try again.', 401, result.code || 'LOGIN_FAILED');
      }
    }

    return success(res, { token: result.token, user: result.user }, 'Login successful');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   SET PIN (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function setPin(req, res, next) {
  try {
    const v = validate(setPinSchema, req.body);
    if (!v.ok) return error(res, v.message, 400, 'VALIDATION_ERROR');

    await authService.setPin(req.user.id, v.data.pin);
    return success(res, {}, 'PIN set successfully');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   VERIFY PIN (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function verifyPin(req, res, next) {
  try {
    const v = validate(verifyPinSchema, req.body);
    if (!v.ok) return error(res, v.message, 400, 'VALIDATION_ERROR');

    const result = await authService.verifyPin(req.user.id, v.data.pin);
    if (!result.ok) {
      switch (result.code) {
        case 'USER_NOT_FOUND': return error(res, 'User not found', 404, 'USER_NOT_FOUND');
        case 'PIN_NOT_SET':    return error(res, 'No PIN has been set for this account', 400, 'PIN_NOT_SET');
        case 'PIN_INVALID':
        default:               return error(res, 'Incorrect PIN', 401, 'PIN_INVALID');
      }
    }

    return success(res, {}, 'PIN verified');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   GET ME (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function getMe(req, res, next) {
  try {
    const user = await authService.getMe(req.user.id);
    if (!user) return error(res, 'User not found', 404, 'USER_NOT_FOUND');
    return success(res, { user });
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   FORGOT PASSWORD (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function forgotPassword(req, res, next) {
  try {
    const v = validate(forgotPasswordSchema, req.body);
    if (!v.ok) return error(res, v.message, 400, 'VALIDATION_ERROR');

    const ip = req.ip || req.headers['x-forwarded-for'] || null;
    const result = await passwordReset.requestReset({ identifier: v.data.identifier, ip });

    if (!result.ok) return error(res, result.message, 400, 'RESET_FAILED');

    return success(res, {}, 'If an account exists, a reset link has been sent to its email.');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   VERIFY RESET TOKEN (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function verifyResetToken(req, res, next) {
  try {
    const userId = String(req.body.userId || '').trim();
    const token  = String(req.body.token  || '').trim();

    if (!userId || !token) {
      return error(res, 'Missing userId or token', 400, 'VALIDATION_ERROR');
    }

    const result = await passwordReset.verifyResetToken({ userId, token });
    if (!result.ok) {
      const msg = result.code === 'TOKEN_EXPIRED'
        ? 'This reset link has expired. Please request a new one.'
        : 'This reset link is invalid.';
      return error(res, msg, 400, result.code);
    }

    return success(res, {}, 'Token is valid');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   RESET PASSWORD (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function resetPassword(req, res, next) {
  try {
    const v = validate(resetPasswordSchema, req.body);
    if (!v.ok) return error(res, v.message, 400, 'VALIDATION_ERROR');

    const result = await passwordReset.completeReset({
      userId: v.data.userId,
      token: v.data.token,
      newPassword: v.data.newPassword,
    });

    if (!result.ok) {
      const msg = result.code === 'TOKEN_EXPIRED'
        ? 'This reset link has expired. Please request a new one.'
        : 'This reset link is invalid or has already been used.';
      return error(res, msg, 400, result.code);
    }

    return success(res, {}, 'Password reset successfully. You can now log in.');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   CHANGE PASSWORD (unchanged)
   ════════════════════════════════════════════════════════════ */
export async function changePassword(req, res, next) {
  try {
    const v = validate(changePasswordSchema, req.body);
    if (!v.ok) return error(res, v.message, 400, 'VALIDATION_ERROR');

    const result = await passwordReset.changePassword({
      userId: req.user.id,
      currentPassword: v.data.currentPassword,
      newPassword: v.data.newPassword,
    });

    if (!result.ok) {
      const msg = result.code === 'WRONG_PASSWORD'
        ? 'Current password is incorrect'
        : 'Could not change password';
      return error(res, msg, 400, result.code);
    }

    return success(res, {}, 'Password changed successfully');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   GET /auth/pin-status
   Now checks webauthn_credentials table → hasBiometric
   ════════════════════════════════════════════════════════════ */
export async function pinStatus(req, res, next) {
  try {
    const userId = req.user?.id;
    if (!userId) return error(res, 'Not authenticated', 401, 'UNAUTHORIZED');

    const { rows } = await query(
      `SELECT pin_hash FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    if (!rows.length) return error(res, 'User not found', 404, 'USER_NOT_FOUND');

    const credCount = await query(
      `SELECT COUNT(*)::int AS n FROM webauthn_credentials WHERE user_id = $1`,
      [userId]
    );
    const hasBiometric = (credCount.rows[0]?.n || 0) > 0;

    return success(res, {
      hasPin: !!rows[0].pin_hash,
      hasBiometric,
      biometricCredentialId: null,
    });
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   WEBAUTHN — REGISTER (begin / verify)
   ════════════════════════════════════════════════════════════ */
export async function webauthnRegisterBegin(req, res, next) {
  try {
    const userId = req.user?.id;
    if (!userId) return error(res, 'Not authenticated', 401, 'UNAUTHORIZED');

    const existing = await getCredentialsForUser(userId);

    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: RP_ID,
      userID: Buffer.from(String(userId)),
      userName: req.user.email || req.user.phone || String(userId),
      userDisplayName:
        req.user.fullName || req.user.name || req.user.email || 'Albarka user',
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({
        id: Buffer.from(c.credentialId, 'base64url'),
        type: 'public-key',
        transports: c.transports || [],
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
        authenticatorAttachment: 'platform',
      },
      supportedAlgorithmIDs: [-7, -257],
    });

    setChallenge(userId, 'register', options.challenge);
    return success(res, options);
  } catch (err) {
    next(err);
  }
}

export async function webauthnRegisterVerify(req, res, next) {
  try {
    const userId = req.user?.id;
    if (!userId) return error(res, 'Not authenticated', 401, 'UNAUTHORIZED');

    const challenge = takeChallenge(userId, 'register');
    if (!challenge) {
      return error(res, 'Registration challenge expired. Please try again.', 400, 'CHALLENGE_EXPIRED');
    }

    const verification = await verifyRegistrationResponse({
      response: req.body,
      expectedChallenge: challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      requireUserVerification: false,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return error(res, 'Biometric registration could not be verified.', 400, 'BIOMETRIC_INVALID');
    }

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;

    const info = {
      credentialId: Buffer.from(credential.id, 'base64url').toString('base64url'),
      publicKey:    Buffer.from(credential.publicKey).toString('base64url'),
      counter:      credential.counter,
      deviceType:   credentialDeviceType,
      backedUp:     credentialBackedUp,
      transports:   req.body?.response?.transports || [],
    };

    await saveCredential(userId, info);

    return success(res, { credentialId: info.credentialId }, 'Biometric registered successfully.');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   WEBAUTHN — LOGIN (begin / verify)
   ════════════════════════════════════════════════════════════ */
export async function webauthnLoginBegin(req, res, next) {
  try {
    const userId = req.user?.id;
    if (!userId) return error(res, 'Not authenticated', 401, 'UNAUTHORIZED');

    const creds = await getCredentialsForUser(userId);
    if (!creds.length) {
      return error(res, 'No biometric credentials are registered for this account.', 400, 'NO_BIOMETRIC');
    }

    const options = await generateAuthenticationOptions({
      rpID: RP_ID,
      userVerification: 'preferred',
      allowCredentials: creds.map((c) => ({
        id: Buffer.from(c.credentialId, 'base64url'),
        type: 'public-key',
        transports: c.transports || [],
      })),
    });

    setChallenge(userId, 'login', options.challenge);
    return success(res, options);
  } catch (err) {
    next(err);
  }
}

export async function webauthnLoginVerify(req, res, next) {
  try {
    const userId = req.user?.id;
    if (!userId) return error(res, 'Not authenticated', 401, 'UNAUTHORIZED');

    const challenge = takeChallenge(userId, 'login');
    if (!challenge) {
      return error(res, 'Login challenge expired. Please try again.', 400, 'CHALLENGE_EXPIRED');
    }

    const credentialId = String(req.body?.id || '').trim();
    if (!credentialId) {
      return error(res, 'Credential id is required.', 400, 'VALIDATION_ERROR');
    }

    const stored = await findCredential(userId, credentialId);
    if (!stored) {
      return error(res, 'Credential not found.', 400, 'CREDENTIAL_NOT_FOUND');
    }

    const verification = await verifyAuthenticationResponse({
      response: req.body,
      expectedChallenge: challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      authenticator: {
        credentialID: Buffer.from(stored.credentialId, 'base64url'),
        credentialPublicKey: Buffer.from(stored.publicKey, 'base64url'),
        counter: Number(stored.counter) || 0,
        transports: stored.transports || [],
      },
      requireUserVerification: false,
    });

    if (!verification.verified) {
      return error(res, 'Biometric verification failed.', 401, 'BIOMETRIC_INVALID');
    }

    await updateCredentialCounter(userId, stored.credentialId, verification.authenticationInfo.newCounter);

    const token = signToken(req.user);
    return success(res, { token }, 'Fingerprint verified.');
  } catch (err) {
    next(err);
  }
}

/* ════════════════════════════════════════════════════════════
   LEGACY ALIASES — kept so existing callers don't break
   ════════════════════════════════════════════════════════════
   Your routes / other pages may still POST to:
     /auth/verify-biometric     (previously: compare credentialId string)
     /auth/register-biometric   (previously: save credentialId string)

   They now delegate to the WebAuthn flow so the browser's real
   assertion is verified cryptographically.
   ════════════════════════════════════════════════════════════ */
export const verifyBiometric   = webauthnLoginVerify;
export const registerBiometric = webauthnRegisterBegin;

/* ════════════════════════════════════════════════════════════
   LOGOUT — canonical + legacy alias
   ════════════════════════════════════════════════════════════ */
async function clearUserSecrets(userId) {
  if (!userId) return;
  await query(
    `UPDATE users
        SET pin_hash = NULL,
            biometric_credential_id = NULL,
            biometric_registered_at = NULL,
            updated_at = NOW()
      WHERE id = $1`,
    [userId]
  );
  // Also drop any registered WebAuthn credentials so re-login
  // starts clean and the PIN setup flow runs again.
  await query(`DELETE FROM webauthn_credentials WHERE user_id = $1`, [userId]);
}

export async function pinLogout(req, res, next) {
  try {
    await clearUserSecrets(req.user?.id);
    return success(res, {}, 'PIN cleared. Next login will require a new PIN.');
  } catch (err) {
    next(err);
  }
}

export async function logout(req, res, next) {
  try {
    await clearUserSecrets(req.user?.id);
    return success(res, {}, 'Logged out. PIN cleared.');
  } catch (err) {
    next(err);
  }
}