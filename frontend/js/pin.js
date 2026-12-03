// frontend/js/pin.js
// ============================================================
// Shatova / Albarka — PIN gate (setup + verify + fingerprint)
//   • Professional loading states
//   • Green feedback for success, red for errors
//   • Working WebAuthn biometric login
//   • Biometric enrollment prompt after PIN setup / login
//   • Slim logout + always-available WhatsApp support
// ============================================================

const API_BASE = '/api/v1';

const PIN_LENGTH = 4;
const HOME_URL   = '/home.html';
const LOGIN_URL  = '/login.html';

// ─── SUPPORT CONFIG (edit this) ────────────────────────────
const SUPPORT_PHONE   = '2348000000000';
const SUPPORT_MESSAGE = 'Hello Albarka Support, I need help accessing my account.';

/* ── AUTH ────────────────────────────────────────────────── */
function getToken() {
  const candidates = [
    localStorage.getItem('token'),
    sessionStorage.getItem('token'),
    localStorage.getItem('shatova_token'),
    sessionStorage.getItem('shatova_token'),
    localStorage.getItem('access_token'),
    sessionStorage.getItem('access_token'),
  ];
  for (const t of candidates) {
    if (t && t !== 'undefined' && t !== 'null' && t.length > 10) return t;
  }
  return null;
}

function clearAuth() {
  ['token', 'shatova_token', 'access_token', 'user'].forEach(k => {
    localStorage.removeItem(k);
    sessionStorage.removeItem(k);
  });
  sessionStorage.removeItem('pinVerified');
  sessionStorage.removeItem('bioPromptShown');
}

function markVerified() {
  sessionStorage.setItem('pinVerified', 'true');
}

function authHeaders(extra) {
  const t = getToken();
  return Object.assign({
    'Content-Type': 'application/json',
  }, t ? { Authorization: 'Bearer ' + t } : {}, extra || {});
}

/* ── DOM ─────────────────────────────────────────────────── */
const lockEl      = document.getElementById('pinLock');
const titleEl     = document.getElementById('pinTitle');
const subtitleEl  = document.getElementById('pinSubtitle');
const dotsEl      = document.getElementById('pinDots');
const dots        = dotsEl ? Array.from(dotsEl.querySelectorAll('.pin-dot')) : [];
const errorEl     = document.getElementById('pinError');
const padEl       = document.getElementById('pinPad');
const bioBtn      = document.getElementById('pinBio');
const bottomBtn   = document.getElementById('pinBottom');
const supportBtn  = document.getElementById('pinSupport');

// Enrollment prompt
const enrollEl        = document.getElementById('pinEnroll');
const enrollTitleEl   = document.getElementById('pinEnrollTitle');
const enrollTextEl    = document.getElementById('pinEnrollText');
const enrollYesBtn    = document.getElementById('pinEnrollYes');
const enrollYesLabel  = document.getElementById('pinEnrollYesLabel');
const enrollNoBtn     = document.getElementById('pinEnrollNo');
const enrollStatusEl  = document.getElementById('pinEnrollStatus');

/* ── STATE ───────────────────────────────────────────────── */
const state = {
  mode: 'setup',
  stage: 'enter',
  pin: '',
  firstPin: '',
  busy: false,
  hasPin: false,
  hasBiometric: false,
  biometricCredentialId: null,
  errorTimer: null,
  originalTitle: '',
  originalSubtitle: '',
  logoutBusy: false,
  bioBusy: false,
  enrollBusy: false,
};

/* ── HELPERS ─────────────────────────────────────────────── */
function paintDots() {
  dots.forEach((d, i) => d.classList.toggle('filled', i < state.pin.length));
}

function clearError() {
  if (state.errorTimer) clearTimeout(state.errorTimer);
  state.errorTimer = null;
  if (dotsEl) dotsEl.classList.remove('error', 'success');
  if (lockEl) lockEl.classList.remove('error', 'success');
  if (errorEl) {
    errorEl.classList.remove('show', 'success');
    errorEl.textContent = '';
  }
}

function showError(msg) {
  clearError();
  if (dotsEl) dotsEl.classList.add('error');
  if (lockEl) lockEl.classList.add('error');
  if (errorEl) {
    errorEl.classList.remove('success');
    errorEl.textContent = msg;
    errorEl.classList.add('show');
  }
  state.errorTimer = setTimeout(() => {
    clearError();
    state.pin = '';
    paintDots();
  }, 1400);
}

function showSuccess(msg) {
  if (dotsEl) dotsEl.classList.remove('error');
  if (lockEl) lockEl.classList.remove('error');
  if (dotsEl) dotsEl.classList.add('success');
  if (lockEl) lockEl.classList.add('success');
  if (errorEl) {
    errorEl.textContent = msg;
    errorEl.classList.add('show', 'success');
  }
}

function setTitles(t, s) {
  if (titleEl)    titleEl.textContent = t;
  if (subtitleEl) subtitleEl.textContent = s;
}

function rememberTitles() {
  state.originalTitle = titleEl ? titleEl.textContent : '';
  state.originalSubtitle = subtitleEl ? subtitleEl.textContent : '';
}

function showLoadingState(titleText, subtitleText) {
  if (titleEl) titleEl.textContent = titleText;
  if (subtitleEl) subtitleEl.textContent = subtitleText;
  if (lockEl) {
    lockEl.classList.remove('error', 'success');
    lockEl.classList.add('loading');
  }
}

function setPadEnabled(enabled) {
  if (!padEl) return;
  padEl.querySelectorAll('.pin-key').forEach(btn => {
    btn.disabled = !enabled;
    btn.style.pointerEvents = enabled ? '' : 'none';
  });
}

/* ── BIOMETRIC HELPERS (WebAuthn) ────────────────────────── */
function base64urlToBuffer(base64url) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const base64 = (base64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  return buf.buffer;
}

function bufferToBase64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let str = '';
  for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function webAuthnSupported() {
  return typeof window !== 'undefined'
      && typeof window.PublicKeyCredential !== 'undefined'
      && !!(navigator.credentials && navigator.credentials.get);
}

/* ── BIOMETRIC LOGIN (verify only — user already enrolled) ── */
async function biometricLogin() {
  if (state.bioBusy || state.busy) return;

  if (!webAuthnSupported()) {
    showError('Biometric login is not supported on this device.');
    return;
  }

  state.bioBusy = true;
  if (bioBtn) {
    bioBtn.classList.add('busy');
    bioBtn.disabled = true;
  }
  showLoadingState('Checking biometrics', 'Touch the sensor to continue');

  try {
    const startRes = await fetch(API_BASE + '/auth/webauthn/login/begin', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({}),
    });
    const startJson = await startRes.json().catch(() => ({}));
    if (!startRes.ok || !startJson.success) {
      throw new Error(startJson.message || 'Could not start biometric login.');
    }

    const options = startJson.data || startJson;
    if (!options.challenge) throw new Error('Server did not return a challenge.');

    const publicKey = {
      challenge: base64urlToBuffer(options.challenge),
      rpId: options.rpId || window.location.hostname,
      timeout: options.timeout || 60000,
      userVerification: options.userVerification || 'preferred',
      allowCredentials: (options.allowCredentials || []).map(c => ({
        id: base64urlToBuffer(c.id),
        type: c.type || 'public-key',
        transports: c.transports,
      })),
    };

    const assertion = await navigator.credentials.get({ publicKey });
    if (!assertion) throw new Error('Biometric cancelled.');

    const payload = {
      id: assertion.id,
      rawId: bufferToBase64url(assertion.rawId),
      type: assertion.type,
      response: {
        clientDataJSON: bufferToBase64url(assertion.response.clientDataJSON),
        authenticatorData: bufferToBase64url(assertion.response.authenticatorData),
        signature: bufferToBase64url(assertion.response.signature),
        userHandle: assertion.response.userHandle
          ? bufferToBase64url(assertion.response.userHandle)
          : null,
      },
    };

    const verifyRes = await fetch(API_BASE + '/auth/webauthn/login/verify', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const verifyJson = await verifyRes.json().catch(() => ({}));

    if (!verifyRes.ok || !verifyJson.success) {
      throw new Error(verifyJson.message || 'Biometric verification failed.');
    }

    const data = verifyJson.data || verifyJson;
    if (data.token && data.token.length > 10) {
      localStorage.setItem('token', data.token);
    }

    markVerified();
    showSuccess('Biometric verified');
    if (lockEl) { lockEl.classList.remove('loading'); lockEl.classList.add('success'); }
    setTitles('Access granted', 'Welcome back. Loading your account');
    setTimeout(() => { location.href = HOME_URL; }, 900);
  } catch (err) {
    if (lockEl) lockEl.classList.remove('loading');
    state.bioBusy = false;
    if (bioBtn) {
      bioBtn.classList.remove('busy');
      bioBtn.disabled = false;
    }
    setTitles(state.originalTitle, state.originalSubtitle);

    const name = err && err.name;
    if (name === 'NotAllowedError' || name === 'AbortError') {
      showError('Biometric cancelled. Enter your PIN instead.');
    } else {
      showError(err.message || 'Biometric login failed. Please use your PIN.');
    }
  }
}

/* ── BIOMETRIC ENROLLMENT (register this device) ─────────── */
async function enrollBiometric() {
  if (state.enrollBusy) return;

  if (!webAuthnSupported()) {
    setEnrollStatus('Your browser does not support biometric login.', 'error');
    return;
  }

  state.enrollBusy = true;
  enrollYesBtn.disabled = true;
  enrollYesBtn.classList.add('busy');
  enrollYesLabel.textContent = 'Starting…';
  setEnrollStatus('Follow the prompt on your device…');

  try {
    // 1. Begin
    const beginRes = await fetch(API_BASE + '/auth/webauthn/register/begin', {
      method: 'POST',
      headers: authHeaders(),
      body: '{}',
    });
    const beginJson = await beginRes.json().catch(() => ({}));
    if (!beginRes.ok || !beginJson.success) {
      throw new Error(beginJson.message || 'Could not start biometric enrollment.');
    }

    const options = beginJson.data || beginJson;
    if (!options.challenge) throw new Error('Server did not return a challenge.');

    const publicKey = {
      ...options,
      challenge: base64urlToBuffer(options.challenge),
      user: { ...options.user, id: base64urlToBuffer(options.user.id) },
      excludeCredentials: (options.excludeCredentials || []).map(c => ({
        ...c, id: base64urlToBuffer(c.id),
      })),
    };

    // 2. Prompt the device
    const cred = await navigator.credentials.create({ publicKey });
    if (!cred) throw new Error('Enrollment cancelled.');

    // 3. Verify on server
    const verifyRes = await fetch(API_BASE + '/auth/webauthn/register/verify', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        id: cred.id,
        rawId: bufferToBase64url(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: bufferToBase64url(cred.response.clientDataJSON),
          attestationObject: bufferToBase64url(cred.response.attestationObject),
          transports: cred.response.getTransports?.() || [],
        },
      }),
    });
    const verifyJson = await verifyRes.json().catch(() => ({}));

    if (!verifyRes.ok || !verifyJson.success) {
      throw new Error(verifyJson.message || 'Biometric enrollment failed.');
    }

    state.hasBiometric = true;

    // Show green check briefly, then continue to home
    setEnrollStatus('Biometric enabled ✓', 'success');
    enrollYesLabel.textContent = 'Enabled';
    if (lockEl) { lockEl.classList.remove('loading'); lockEl.classList.add('success'); }
    if (dotsEl) { dotsEl.classList.remove('error'); dotsEl.classList.add('success'); }
    setTitles('All set', 'Loading your account');

    setTimeout(() => { location.href = HOME_URL; }, 1100);
  } catch (err) {
    state.enrollBusy = false;
    enrollYesBtn.disabled = false;
    enrollYesBtn.classList.remove('busy');
    enrollYesLabel.textContent = 'Try again';

    const name = err && err.name;
    if (name === 'NotAllowedError' || name === 'AbortError') {
      setEnrollStatus('Cancelled. You can enable it later in settings.', 'error');
    } else {
      setEnrollStatus(err.message || 'Enrollment failed. You can enable it later.', 'error');
    }
  }
}

/* ── ENROLLMENT PROMPT UI ────────────────────────────────── */
function setEnrollStatus(msg, tone) {
  if (!enrollStatusEl) return;
  enrollStatusEl.hidden = !msg;
  enrollStatusEl.textContent = msg || '';
  enrollStatusEl.classList.remove('is-success', 'is-error');
  if (tone === 'success') enrollStatusEl.classList.add('is-success');
  if (tone === 'error')   enrollStatusEl.classList.add('is-error');
}

function hideKeypadForEnroll() {
  if (padEl) padEl.style.display = 'none';
  if (dotsEl) dotsEl.style.display = 'none';
  if (errorEl) errorEl.style.display = 'none';
}

function restoreKeypad() {
  if (padEl) padEl.style.display = '';
  if (dotsEl) dotsEl.style.display = '';
  if (errorEl) errorEl.style.display = '';
}

/**
 * Show the enrollment prompt.
 * @param {object} opts
 * @param {'post-setup'|'post-login'} opts.context
 */
function showEnrollPrompt({ context = 'post-setup' } = {}) {
  if (!enrollEl) {
    // Element missing → just go to home
    location.href = HOME_URL;
    return;
  }

  if (!webAuthnSupported()) {
    // Silent skip — user's device can't do biometrics
    location.href = HOME_URL;
    return;
  }

  state.enrollContext = context;

  // Reset UI
  setEnrollStatus('');
  enrollYesBtn.disabled = false;
  enrollYesBtn.classList.remove('busy');
  enrollYesLabel.textContent = 'Enable biometric';

  if (context === 'post-login') {
    if (enrollTitleEl) enrollTitleEl.textContent = 'Enable biometric login?';
    if (enrollTextEl) {
      enrollTextEl.textContent =
        'Unlock faster next time with your fingerprint or Face ID.';
    }
  } else {
    if (enrollTitleEl) enrollTitleEl.textContent = 'Add biometric login?';
    if (enrollTextEl) {
      enrollTextEl.textContent =
        'Your PIN is ready. Want to unlock faster with your fingerprint or Face ID?';
    }
  }

  // Swap the keypad for the prompt
  hideKeypadForEnroll();
  enrollEl.hidden = false;

  // Update titles
  setTitles('One last step', 'You can change this later in settings');

  // If user already registered once in this session, don't nag again
  sessionStorage.setItem('bioPromptShown', '1');
}

/* ── MODES ───────────────────────────────────────────────── */
function showSetupMode() {
  state.mode = 'setup';
  state.stage = 'enter';
  state.firstPin = '';
  state.pin = '';
  setTitles('Create your PIN', 'Set a 4-digit PIN to secure your transactions');
  rememberTitles();
  if (lockEl) { lockEl.classList.remove('setup', 'loading', 'success'); lockEl.classList.add('setup'); }
  if (dotsEl) dotsEl.classList.add('setup');
  if (bioBtn) bioBtn.hidden = true;
  if (bottomBtn) { bottomBtn.textContent = 'Cancel'; bottomBtn.classList.remove('primary'); }
  if (enrollEl) enrollEl.hidden = true;
  restoreKeypad();
  paintDots();
  clearError();
  setPadEnabled(true);
}

function showConfirmStage() {
  state.stage = 'confirm';
  state.pin = '';
  setTitles('Confirm your PIN', 'Please re-enter the same 4 digits');
  rememberTitles();
  if (lockEl) lockEl.classList.remove('loading');
  paintDots();
  clearError();
  setPadEnabled(true);
}

function showVerifyMode() {
  state.mode = 'verify';
  state.stage = 'enter';
  state.pin = '';
  setTitles('Welcome back', 'Enter your 4-digit PIN to continue');
  rememberTitles();
  if (lockEl) lockEl.classList.remove('setup', 'loading', 'success');
  if (dotsEl) dotsEl.classList.remove('setup');
  if (bottomBtn) { bottomBtn.textContent = 'Log Out'; bottomBtn.classList.remove('primary'); }
  if (bioBtn && state.hasBiometric) bioBtn.hidden = false;
  if (enrollEl) enrollEl.hidden = true;
  restoreKeypad();
  paintDots();
  clearError();
  setPadEnabled(true);
}

/* ── KEY ─────────────────────────────────────────────────── */
function pushDigit(d) {
  if (state.busy || state.enrollBusy) return;
  if (state.pin.length >= PIN_LENGTH) return;
  state.pin += d;
  paintDots();
  if (state.pin.length === PIN_LENGTH) setTimeout(onComplete, 180);
}

function backspace() {
  if (state.busy || state.enrollBusy) return;
  state.pin = state.pin.slice(0, -1);
  paintDots();
  clearError();
}

function clearAll() {
  if (state.busy || state.enrollBusy) return;
  state.pin = '';
  paintDots();
  clearError();
}

/* ── API ─────────────────────────────────────────────────── */
async function api(path, body) {
  const res = await fetch(API_BASE + path, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok && json.success, json, status: res.status };
}

/* ── FLOW ────────────────────────────────────────────────── */
async function onComplete() {
  if (state.mode === 'verify') return verifyPin();
  if (state.stage === 'enter') {
    state.firstPin = state.pin;
    showConfirmStage();
    return;
  }
  if (state.stage === 'confirm') return savePin();
}

/* ── SAVE PIN (setup flow) ───────────────────────────────── */
async function savePin() {
  if (state.pin !== state.firstPin) {
    showError('The PINs you entered do not match. Please try again.');
    state.firstPin = '';
    setTimeout(showSetupMode, 1400);
    return;
  }

  state.busy = true;
  setPadEnabled(false);
  showLoadingState('Securing your account', 'Your PIN is being encrypted and saved');

  try {
    const r = await api('/auth/set-pin', { pin: state.pin, confirmPin: state.pin });

    if (r.ok) {
      markVerified();
      showSuccess('PIN created successfully');
      if (lockEl) { lockEl.classList.remove('loading'); lockEl.classList.add('success'); }
      setTitles('PIN created', 'One more step to unlock faster');

      // ── KEY CHANGE ──────────────────────────────────────
      // Instead of redirecting immediately, offer biometric.
      // If the user already has a biometric registered, skip
      // straight to home.
      state.busy = false;
      setPadEnabled(true);

      if (state.hasBiometric) {
        setTimeout(() => { location.href = HOME_URL; }, 700);
      } else {
        setTimeout(() => showEnrollPrompt({ context: 'post-setup' }), 500);
      }
      return;
    }

    if (lockEl) lockEl.classList.remove('loading');
    state.busy = false;
    setPadEnabled(true);
    setTitles(state.originalTitle, state.originalSubtitle);
    showError(r.json.message || 'We could not save your PIN at this time. Please try again.');
  } catch (e) {
    if (lockEl) lockEl.classList.remove('loading');
    state.busy = false;
    setPadEnabled(true);
    setTitles(state.originalTitle, state.originalSubtitle);
    showError('A network error occurred. Please check your connection and try again.');
  }
}

/* ── VERIFY PIN ──────────────────────────────────────────── */
async function verifyPin() {
  state.busy = true;
  setPadEnabled(false);
  showLoadingState('Verifying your identity', 'Confirming your PIN. This will only take a moment');

  try {
    const r = await api('/auth/verify-pin', { pin: state.pin });

    if (r.ok) {
      markVerified();
      showSuccess('Identity verified');
      if (lockEl) { lockEl.classList.remove('loading'); lockEl.classList.add('success'); }
      setTitles('Access granted', 'Welcome back. Loading your account');
      setTimeout(() => { location.href = HOME_URL; }, 700);
      return;
    }

    if (lockEl) lockEl.classList.remove('loading');
    state.busy = false;
    setPadEnabled(true);
    setTitles(state.originalTitle, state.originalSubtitle);
    showError('Incorrect PIN. Please try again.');
  } catch (e) {
    if (lockEl) lockEl.classList.remove('loading');
    state.busy = false;
    setPadEnabled(true);
    setTitles(state.originalTitle, state.originalSubtitle);
    showError('A network error occurred. Please check your connection and try again.');
  }
}

/* ── EVENTS ──────────────────────────────────────────────── */
if (padEl) {
  padEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.pin-key');
    if (!btn || btn.disabled) return;
    const key = btn.dataset.key;
    btn.classList.add('pressed');
    setTimeout(() => btn.classList.remove('pressed'), 120);
    if (key === 'clear') clearAll();
    else if (key === 'back') backspace();
    else if (/^[0-9]$/.test(key)) pushDigit(key);
  });
}

document.addEventListener('keydown', (e) => {
  if (state.busy || state.enrollBusy) return;
  // Ignore keys while enrollment prompt is visible
  if (enrollEl && !enrollEl.hidden) return;
  if (e.key >= '0' && e.key <= '9') pushDigit(e.key);
  else if (e.key === 'Backspace') backspace();
  else if (e.key === 'Escape') clearAll();
  else if (e.key === 'Enter' && state.pin.length === PIN_LENGTH) onComplete();
});

/* ── BIOMETRIC BUTTON ────────────────────────────────────── */
if (bioBtn) {
  bioBtn.addEventListener('click', biometricLogin);
}

/* ── ENROLLMENT PROMPT BUTTONS ───────────────────────────── */
if (enrollYesBtn) {
  enrollYesBtn.addEventListener('click', enrollBiometric);
}

if (enrollNoBtn) {
  enrollNoBtn.addEventListener('click', () => {
    // Skip → home
    location.href = HOME_URL;
  });
}

/* ── BOTTOM BUTTON — Log Out / Cancel (slim) ─────────────── */
if (bottomBtn) {
  bottomBtn.addEventListener('click', async () => {
    if (state.logoutBusy) return;
    state.logoutBusy = true;

    bottomBtn.disabled = true;
    bottomBtn.style.pointerEvents = 'none';
    bottomBtn.innerHTML = '<span class="pin-spinner"></span> Signing out';

    setPadEnabled(false);

    if (titleEl) titleEl.textContent = 'Signing out';
    if (subtitleEl) subtitleEl.textContent = 'Thank you for banking with Albarka';
    if (errorEl) {
      errorEl.classList.remove('show', 'success');
      errorEl.textContent = '';
    }

    try {
      if (state.mode === 'verify') {
        await fetch(API_BASE + '/auth/pin-logout', {
          method: 'POST',
          headers: authHeaders(),
        }).catch(() => {});
      }
    } finally {
      clearAuth();
      setTimeout(() => { location.href = LOGIN_URL; }, 500);
    }
  });
}

/* ── SUPPORT / WHATSAPP BUTTON ───────────────────────────── */
if (supportBtn) {
  supportBtn.addEventListener('click', () => {
    const message = encodeURIComponent(SUPPORT_MESSAGE);
    const url = `https://wa.me/${SUPPORT_PHONE}?text=${message}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  });
}

/* ── BOOT ────────────────────────────────────────────────── */
(async function boot() {
  const token = getToken();

  if (!token) {
    location.href = LOGIN_URL;
    return;
  }

  if (sessionStorage.getItem('pinVerified') === 'true') {
    location.replace(HOME_URL);
    return;
  }

  try {
    const res = await fetch(API_BASE + '/auth/pin-status', { headers: authHeaders() });
    const json = await res.json().catch(() => ({}));
    const data = json.data || json;

    state.hasPin = !!data.hasPin;
    state.hasBiometric = !!data.hasBiometric;
    state.biometricCredentialId = data.biometricCredentialId || null;

    if (state.hasPin) {
      showVerifyMode();

      // If user already has a PIN but no biometric, and we
      // haven't nudged them this session → offer enrollment.
      if (!state.hasBiometric
          && webAuthnSupported()
          && !sessionStorage.getItem('bioPromptShown')) {
        // Delay a bit so the user sees the PIN UI first.
        setTimeout(() => showEnrollPrompt({ context: 'post-login' }), 600);
      }
    } else {
      showSetupMode();
    }
  } catch (err) {
    showSetupMode();
  }

  paintDots();
  clearError();
})();