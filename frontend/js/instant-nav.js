// frontend/js/instant-nav.js
// v6 — masterclass hardening: throttled observer, save-data aware,
//      bfcache-safe, one-fire-per-click safety net, dedup prefetches
// ============================================================
//   • Prefetch ONLY when the user truly intends to navigate
//   • Skips service cards, balance buttons, transaction rows,
//     and anything with an inline onclick (they self-navigate)
//   • Hover-intent 120ms — casual mouse-passes ignored
//   • Never blocks clicks, never races other handlers
//   • Safety net ONLY fires for plain <a> links that got stuck
// ============================================================
(function () {
  'use strict';

  const PREFETCH_ON_IDLE = [
    '/home.html',
    '/fund-wallet.html',
    '/transactions.html',
    '/profile.html',
  ];

  const API_WARMUP = {
    '/home.html':         ['/wallet/transactions?limit=5', '/auth/me'],
    '/transactions.html': ['/wallet/transactions?limit=30'],
    '/fund-wallet.html':  ['/wallet/balance'],
  };

  const API_BASE = (window.API_BASE || '').replace(/\/$/, '');
  const HOVER_INTENT_MS = 120;

  /* ---------------------------------------------------------
     Global dedup — survives double-evaluation (bfcache, etc.)
     --------------------------------------------------------- */
  const prefetched = (() => {
    if (window.__INSTANT_NAV_PREFETCHED__ instanceof Set) {
      return window.__INSTANT_NAV_PREFETCHED__;
    }
    const s = new Set();
    window.__INSTANT_NAV_PREFETCHED__ = s;
    return s;
  })();

  /* ---------------------------------------------------------
     Bail early in hostile environments
     --------------------------------------------------------- */
  const reduceMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const saveData = !!(navigator.connection && navigator.connection.saveData);
  const SLOW_CONN = !!(navigator.connection &&
    /(^slow-2g$|^2g$)/.test(navigator.connection.effectiveType || ''));

  const shouldPrefetch = !reduceMotion && !saveData && !SLOW_CONN;

  /* ============================================================
     ⭐ Elements that handle their OWN navigation / loading.
     These must be completely ignored by instant-nav — otherwise
     the 250ms safety net races the inline handler and kills
     the smooth loading state.
     ============================================================ */
  function isSelfNavigating(el) {
    if (!el) return false;

    if (el.hasAttribute('onclick')) return true;

    if (el.closest('.svc-card')) return true;
    if (el.closest('.balance-actions')) return true;
    if (el.closest('.tx-item')) return true;
    if (el.closest('.txm-backdrop')) return true;
    if (el.closest('.txm-foot')) return true;

    if (el.classList.contains('btn-loading')) return true;
    if (el.classList.contains('is-loading')) return true;
    if (el.dataset.loading === '1') return true;
    if (el.dataset.navigating === '1') return true;

    if (el.hasAttribute('data-no-transition')) return true;
    if (el.hasAttribute('data-no-prefetch')) return true;

    return false;
  }

  /* ---------------------------------------------------------
     Prefetch HTML + warm API
     --------------------------------------------------------- */
  function prefetch(url) {
    if (!url) return;
    if (!shouldPrefetch) return;
    if (document.hidden) return;

    let cleanUrl = url;
    try {
      const u = new URL(url, location.href);
      if (u.origin !== location.origin) return;
      if (u.pathname === location.pathname && u.search === location.search) return;
      cleanUrl = u.pathname + u.search;
    } catch { return; }

    if (prefetched.has(cleanUrl)) return;
    prefetched.add(cleanUrl);

    /* Prefetch HTML — skip if a <link> already exists */
    try {
      const alreadyLinked = document.head.querySelector(
        `link[rel="prefetch"][href="${CSS.escape(cleanUrl)}"]`
      );
      if (!alreadyLinked) {
        const link = document.createElement('link');
        link.rel = 'prefetch';
        link.href = cleanUrl;
        link.as = 'document';
        document.head.appendChild(link);
      }
    } catch {}

    /* Warm API endpoints */
    const apis = API_WARMUP[cleanUrl] || [];
    const token = localStorage.getItem('token') || sessionStorage.getItem('token');

    apis.forEach((path) => {
      try {
        fetch(API_BASE + path, {
          credentials: 'same-origin',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: 'force-cache',
        }).catch(() => {});
      } catch {}
    });
  }

  /* ---------------------------------------------------------
     Wire a single <a> (or <area>)
     --------------------------------------------------------- */
  function wire(a) {
    if (!a || a.dataset.pfWired === '1') return;

    const href = a.getAttribute('href');
    if (!href) return;
    if (/^(#|mailto:|tel:|javascript:)/i.test(href)) return;
    if (a.target && a.target !== '_self') return;
    if (a.hasAttribute('download')) return;
    if (isSelfNavigating(a)) return;

    a.dataset.pfWired = '1';

    let hoverTimer = null;

    const onEnter = () => {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        try { prefetch(a.href); } catch {}
      }, HOVER_INTENT_MS);
    };

    const onLeave = () => {
      clearTimeout(hoverTimer);
    };

    a.addEventListener('mouseenter', onEnter, { passive: true });
    a.addEventListener('mouseleave', onLeave, { passive: true });

    a.addEventListener('focus', () => {
      try { prefetch(a.href); } catch {}
    }, { passive: true });
  }

  function wireAll() {
    document.querySelectorAll('a[href]:not([data-pf-wired="1"]), area[href]:not([data-pf-wired="1"])')
      .forEach(wire);
  }

  /* ---------------------------------------------------------
     Idle warmup — top destinations only, once page is quiet
     --------------------------------------------------------- */
  function idleWarm() {
    if (!shouldPrefetch) return;
    const run = () => {
      PREFETCH_ON_IDLE.forEach((p) => {
        if (location.pathname === p) return;
        try { prefetch(p); } catch {}
      });
    };
    if ('requestIdleCallback' in window) {
      requestIdleCallback(run, { timeout: 2000 });
    } else {
      setTimeout(run, 800);
    }
  }

  /* ---------------------------------------------------------
     SAFETY NET — only for plain <a> links (no inline onclick)
     Fires once per click; aborts if the page has already moved.
     --------------------------------------------------------- */
  let _safetyNetTimer = null;
  let _safetyNetStartedAt = 0;

  document.addEventListener('click', function (e) {
    if (e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    if (a.target && a.target !== '_self') return;
    if (a.hasAttribute('download')) return;
    if (isSelfNavigating(a)) return;

    const rawHref = a.getAttribute('href');
    if (!rawHref) return;
    if (/^(#|mailto:|tel:|javascript:)/i.test(rawHref)) return;

    let url;
    try { url = new URL(a.href, location.href); } catch { return; }
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return;

    const startHref = location.href;
    const target = a.href;
    const startedAt = Date.now();

    // Cancel any previous timer (a second click must not double-fire)
    if (_safetyNetTimer) clearTimeout(_safetyNetTimer);
    _safetyNetStartedAt = startedAt;

    _safetyNetTimer = setTimeout(() => {
      // Only fire if THIS click is still the latest
      if (_safetyNetStartedAt !== startedAt) return;
      if (location.href === startHref) {
        window.location.href = target;
      }
      _safetyNetTimer = null;
    }, 250);
  }, false);

  /* ---------------------------------------------------------
     Watch for late-injected links — throttled, batched
     --------------------------------------------------------- */
  let _moQueued = false;
  function observe() {
    const mo = new MutationObserver(() => {
      if (_moQueued) return;
      _moQueued = true;
      const run = () => {
        _moQueued = false;
        wireAll();
      };
      if ('requestIdleCallback' in window) {
        requestIdleCallback(run, { timeout: 500 });
      } else {
        setTimeout(run, 60);
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }

  /* ---------------------------------------------------------
     Boot — also clear pending safety net on pageshow (bfcache)
     --------------------------------------------------------- */
  function boot() {
    wireAll();
    observe();
    idleWarm();
  }

  window.addEventListener('pageshow', function () {
    // Cancel any leftover safety net from before bfcache
    if (_safetyNetTimer) {
      clearTimeout(_safetyNetTimer);
      _safetyNetTimer = null;
    }
    // Re-wire in case bfcache restored un-wired DOM
    wireAll();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();