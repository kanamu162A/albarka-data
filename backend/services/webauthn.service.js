// services/webauthn.service.js
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { env } from '../env/env.js';

/*
  REQUIRED ENV VARS (add to .env):

    WEBAUTHN_RP_ID        = albarkadata.com          (no protocol, no path, no port)
    WEBAUTHN_RP_NAME      = Albarka Data
    WEBAUTHN_ORIGIN       = https://albarkadata.com  (full origin, no trailing slash)

  Local dev:
    WEBAUTHN_RP_ID        = localhost
    WEBAUTHN_ORIGIN       = http://localhost:3000

  On Render with custom domain albarkadata.com:
    WEBAUTHN_RP_ID        = albarkadata.com
    WEBAUTHN_ORIGIN       = https://albarkadata.com

  NOTE: RP_ID must be a registrable domain suffix of the ORIGIN's host.
        https://www.albarkadata.com origin requires RP_ID = albarkadata.com
        (www is a subdomain — allowed).
*/

const RP_ID   = process.env.WEBAUTHN_RP_ID   || 'localhost';
const RP_NAME = process.env.WEBAUTHN_RP_NAME || 'Albarka Data';
const ORIGIN  = process.env.WEBAUTHN_ORIGIN  || 'http://localhost:3000';

// Challenges are short-lived (< 60s). In-memory is fine for single-instance,
// but use Redis/DB if you scale horizontally.
const challengeStore = new Map(); // key: `${userId}:${type}` -> challenge
const CHALLENGE_TTL = 5 * 60 * 1000; // 5 min

function setChallenge(userId, type, challenge) {
  const key = `${userId}:${type}`;
  challengeStore.set(key, { challenge, expires: Date.now() + CHALLENGE_TTL });
}

function takeChallenge(userId, type) {
  const key = `${userId}:${type}`;
  const entry = challengeStore.get(key);
  challengeStore.delete(key);
  if (!entry || entry.expires < Date.now()) return null;
  return entry.challenge;
}

export function getRpConfig() {
  return { rpId: RP_ID, rpName: RP_NAME, origin: ORIGIN };
}

/* ── REGISTRATION ─────────────────────────────────────── */

export async function buildRegistrationOptions(user, existingCredentials = []) {
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: RP_ID,
    userID: Buffer.from(String(user.id)),
    userName: user.email || user.phone || String(user.id),
    userDisplayName: user.fullName || user.name || user.email || 'Albarka user',
    attestationType: 'none',
    excludeCredentials: existingCredentials.map((c) => ({
      id: Buffer.from(c.credentialId, 'base64url'),
      type: 'public-key',
      transports: c.transports || [],
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'preferred',
      authenticatorAttachment: 'platform',
    },
    supportedAlgorithmIDs: [-7, -257], // ES256, RS256
  });

  setChallenge(user.id, 'register', options.challenge);
  return options;
}

export async function verifyRegistration(user, response, expectedChallenge) {
  const challenge = expectedChallenge || takeChallenge(user.id, 'register');
  if (!challenge) {
    throw new Error('Registration challenge expired. Please try again.');
  }

  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRPID: RP_ID,
    requireUserVerification: false,
  });

  if (!verification.verified || !verification.registrationInfo) {
    throw new Error('Biometric registration could not be verified.');
  }

  const { credential, credentialDeviceType, credentialBackedUp } =
    verification.registrationInfo;

  return {
    credentialId: Buffer.from(credential.id, 'base64url').toString('base64url'),
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
    transports: response.response?.transports || [],
  };
}

/* ── AUTHENTICATION ───────────────────────────────────── */

export async function buildAuthenticationOptions(user, credentials = []) {
  if (!credentials.length) {
    throw new Error('No biometric credentials are registered for this account.');
  }

  const options = await generateAuthenticationOptions({
    rpID: RP_ID,
    userVerification: 'preferred',
    allowCredentials: credentials.map((c) => ({
      id: Buffer.from(c.credentialId, 'base64url'),
      type: 'public-key',
      transports: c.transports || [],
    })),
  });

  setChallenge(user.id, 'login', options.challenge);
  return options;
}

export async function verifyLogin(response, expectedChallenge, storedCredential) {
  if (!storedCredential) {
    throw new Error('Credential not found for this device.');
  }

  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: ORIGIN,
    expectedRPID: RP_ID,
    authenticator: {
      credentialID: Buffer.from(storedCredential.credentialId, 'base64url'),
      credentialPublicKey: Buffer.from(storedCredential.publicKey, 'base64url'),
      counter: Number(storedCredential.counter) || 0,
      transports: storedCredential.transports || [],
    },
    requireUserVerification: false,
  });

  if (!verification.verified) {
    throw new Error('Biometric verification failed.');
  }

  return {
    newCounter: verification.authenticationInfo.newCounter,
  };
}

export function consumeLoginChallenge(userId) {
  return takeChallenge(userId, 'login');
}