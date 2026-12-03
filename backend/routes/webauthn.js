// routes/webauthn.js
const express = require('express');
const crypto  = require('crypto');
const {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');

const router = express.Router();

const RP_ID   = process.env.RP_ID   || 'yourdomain.com';   // no protocol, no path
const RP_NAME = process.env.RP_NAME || 'Albarka';
const ORIGIN  = process.env.ORIGIN  || `https://${RP_ID}`;

// In-memory challenge store — replace with Redis/DB in production
const challenges = new Map(); // userId -> challenge

// GET current user from your auth middleware
const { requireAuth } = require('../middleware/auth');

router.post('/login/begin', requireAuth, async (req, res) => {
  try {
    const user = req.user;
    const creds = await db.getBiometricCredentials(user.id); // [{credentialID, transports}]
    if (!creds.length) {
      return res.status(400).json({ success: false, message: 'No biometric credentials registered.' });
    }

    const options = await generateAuthenticationOptions({
      rpID: RP_ID,
      userVerification: 'preferred',
      allowCredentials: creds.map(c => ({
        id: Buffer.from(c.credentialID, 'base64url'),
        type: 'public-key',
        transports: c.transports,
      })),
    });

    challenges.set(user.id, options.challenge);

    res.json({ success: true, data: options });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});

router.post('/login/verify', requireAuth, async (req, res) => {
  try {
    const user = req.user;
    const expectedChallenge = challenges.get(user.id);
    if (!expectedChallenge) {
      return res.status(400).json({ success: false, message: 'No challenge in progress.' });
    }

    const cred = await db.getBiometricCredentialByCredentialId(req.body.id);
    if (!cred || cred.userId !== user.id) {
      return res.status(400).json({ success: false, message: 'Credential not found.' });
    }

    const verification = await verifyAuthenticationResponse({
      response: req.body,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      authenticator: {
        credentialID: Buffer.from(cred.credentialID, 'base64url'),
        credentialPublicKey: Buffer.from(cred.publicKey, 'base64url'),
        counter: cred.counter,
      },
    });

    if (!verification.verified) {
      return res.status(400).json({ success: false, message: 'Verification failed.' });
    }

    await db.updateBiometricCounter(cred.id, verification.authenticationInfo.newCounter);
    challenges.delete(user.id);

    // Optionally re-issue JWT
    const token = signToken(user);

    res.json({ success: true, data: { token } });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});

module.exports = router;