(function () {
  'use strict';

  if (window.__API_BASE__) {
    window.API_BASE = String(window.__API_BASE__).replace(/\/+$/, '');
    return;
  }

  const meta = document.querySelector('meta[name="api-base"]');
  if (meta && meta.content) {
    window.API_BASE = meta.content.trim().replace(/\/+$/, '');
    return;
  }

  const { protocol, host, hostname } = window.location;

  if (protocol === 'file:') {
    window.API_BASE = 'http://localhost:7000/api/v1';
    return;
  }

  const isProd =
    hostname === 'albarka-data.onrender.com' ||
    hostname === 'albarka.com' ||
    hostname.endsWith('.albarka.com');

  window.API_BASE = isProd
    ? `https://${host}/api/v1`
    : `${protocol}//${host}/api/v1`;

  if (window.console && window.console.debug) {
    console.debug('[api.js] API_BASE =', window.API_BASE);
  }
})();

(function applySavedTheme() {
  try {
    const saved = localStorage.getItem('albarka_theme') || 'light';
    document.documentElement.dataset.theme = saved;
  } catch (e) { /* ignore */ }
})();

(function applySavedFontSize() {
  try {
    const saved = localStorage.getItem('albarka_fontsize') || 'medium';
    const zoomMap = { small: 0.9, medium: 1, large: 1.1 };
    const zoom = zoomMap[saved] || 1;
    document.body.style.zoom = zoom;
  } catch (e) { /* ignore */ }
})();