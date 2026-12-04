// services/webauthn.service.js
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';

const RP_ID   = process.env.WEBAUTHN_RP_ID   || 'localhost';
const RP_NAME = process.env.WEBAUTHN_RP_NAME || 'Albarka Data';
const ORIGIN  = process.env.WEBAUTHN_ORIGIN  || 'http://localhost:3000';

// Unified challenge storage
const challengeStore = new Map();
const CHALLENGE_TTL = 5 * 60 * 1000;

export function setChallenge(userId, type, challenge) {
  challengeStore.set(`${userId}:${type}`, {
    challenge,
    expires: Date.now() + CHALLENGE_TTL,
  });
}

export function takeChallenge(userId, type) {
  const key = `${userId}:${type}`;
  const entry = challengeStore.get(key);
  challengeStore.delete(key);
  if (!entry || entry.expires < Date.now()) return null;
  return entry.challenge;
}

export function getRpConfig() {
  return { rpId: RP_ID, rpName: RP_NAME, origin: ORIGIN };
}

/* ── Registration ─────────────────────────────────────── */

export async function buildRegistrationOptions(user, existingCredentials = []) {
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: RP_ID,
    userID: Buffer.from(String(user.id)),
    userName: user.email || user.phone || String(user.id),
    userDisplayName: user.fullName || user.name || user.email || 'Albarka user',
    attestationType: 'none',
    excludeCredentials: existingCredentials.map((c) => ({
      id: c.credentialId,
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

  setChallenge(user.id, 'register', options.challenge);
  return options;
}

export async function verifyRegistration(user, response) {
  const challenge = takeChallenge(user.id, 'register');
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

  // v13+ returns credential under registrationInfo.credential
  const { credential, credentialDeviceType, credentialBackedUp } =
    verification.registrationInfo;

  return {
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
    transports: credential.transports || [],
  };
}

/* ── Authentication ───────────────────────────────────── */

export async function buildAuthenticationOptions(user, credentials = []) {
  if (!credentials.length) {
    throw new Error('No biometric credentials are registered for this account.');
  }

  const options = await generateAuthenticationOptions({
    rpID: RP_ID,
    userVerification: 'preferred',
    allowCredentials: credentials.map((c) => ({
      id: c.credentialId,
      type: 'public-key',
      transports: c.transports || [],
    })),
  });

  setChallenge(user.id, 'login', options.challenge);
  return options;
}

export async function verifyLogin(userId, response, storedCredential) {
  const challenge = takeChallenge(userId, 'login');
  if (!challenge) {
    throw new Error('Login challenge expired. Please try again.');
  }

  if (!storedCredential) {
    throw new Error('Credential not found for this device.');
  }

  // v13+ uses `credential` field, not `authenticator`
  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: ORIGIN,
    expectedRPID: RP_ID,
    credential: {
      id: storedCredential.credentialId,
      publicKey: Buffer.from(storedCredential.publicKey, 'base64url'),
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