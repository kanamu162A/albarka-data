```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">

  <title>Settings - Albarka Data</title>

  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">

  <link rel="stylesheet" href="/css/layout.css">
  <link rel="stylesheet" href="/css/settings.css">
  <link rel="stylesheet" href="/css/theme.css">
</head>

<body>

  <!-- HEADER -->
  <div id="app-header"></div>

  <main class="app-container settings-page">

    <!-- PAGE HEADER -->
    <div class="page-head">
      <button class="back-btn" onclick="location.href='/home.html'" aria-label="Back">
        <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/>
        </svg>
      </button>

      <div class="page-head-titles">
        <div class="page-eyebrow">Account</div>
        <h1 class="page-title">Settings</h1>
      </div>
    </div>

    <!-- PROFILE CARD -->
    <section class="profile-card">
      <div class="profile-avatar" id="profileAvatar">S</div>

      <div class="profile-info">
        <div class="profile-name" id="profileName">Albarka Data User</div>
        <div class="profile-email" id="profileEmail">user@example.com</div>
      </div>

      <a href="/profile.html" class="profile-edit" aria-label="Edit profile">
        <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/>
        </svg>
      </a>
    </section>

    <!-- APPEARANCE -->
    <section class="settings-section">
      <div class="section-title">Appearance</div>

      <div class="settings-card">

        <!-- THEME -->
        <div class="settings-row">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Dark Mode</div>
            <div class="row-sub">Switch between light and dark</div>
          </div>

          <label class="switch">
            <input type="checkbox" id="themeToggle">
            <span class="switch-slider"></span>
          </label>
        </div>

        <!-- FONT SIZE -->
        <div class="settings-row">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h12M4 18h8"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Font Size</div>
            <div class="row-sub">Adjust app text size</div>
          </div>

          <div class="segment" id="fontSizeSegment">
            <button type="button" data-size="small">A</button>
            <button type="button" data-size="medium" class="active">A</button>
            <button type="button" data-size="large">A</button>
          </div>
        </div>

      </div>
    </section>

    <!-- ACCOUNT -->
    <section class="settings-section">
      <div class="section-title">Account</div>

      <div class="settings-card">

        <!-- PERSONAL INFORMATION -->
        <a class="settings-row link" href="/profile.html">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Personal Information</div>
            <div class="row-sub">Name, email, phone</div>
          </div>

          <svg class="row-arrow" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/>
          </svg>
        </a>

        <!-- CHANGE PASSWORD -->
        <a class="settings-row link" href="/change-password.html">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Change Password</div>
            <div class="row-sub">Update your account password</div>
          </div>

          <svg class="row-arrow" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/>
          </svg>
        </a>

      </div>
    </section>

    <!-- NOTIFICATIONS -->
    <section class="settings-section">
      <div class="section-title">Notifications</div>

      <div class="settings-card">

        <!-- PUSH NOTIFICATIONS -->
        <div class="settings-row">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Push Notifications</div>
            <div class="row-sub">Transaction alerts and updates</div>
          </div>

          <label class="switch">
            <input type="checkbox" id="pushToggle" checked>
            <span class="switch-slider"></span>
          </label>
        </div>

        <!-- EMAIL NOTIFICATIONS -->
        <div class="settings-row">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Email Notifications</div>
            <div class="row-sub">Receipts and promotions</div>
          </div>

          <label class="switch">
            <input type="checkbox" id="emailToggle">
            <span class="switch-slider"></span>
          </label>
        </div>

      </div>
    </section>

    <!-- PRIVACY & SECURITY -->
    <section class="settings-section">
      <div class="section-title">Privacy &amp; Security</div>

      <div class="settings-card">

        <!-- PRIVACY POLICY -->
        <a class="settings-row link" href="/terms.html#privacy">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Privacy Policy</div>
            <div class="row-sub">How we handle your data</div>
          </div>

          <svg class="row-arrow" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/>
          </svg>
        </a>

      </div>
    </section>

    <!-- SUPPORT -->
    <section class="settings-section">
      <div class="section-title">Support</div>

      <div class="settings-card">

        <!-- CONTACT SUPPORT -->
        <a class="settings-row link" href="/support.html">
          <div class="row-icon">
            <svg viewBox="0 0 24 24" fill="currentColor">
              <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Contact Support</div>
            <div class="row-sub">Chat with our team</div>
          </div>

          <svg class="row-arrow" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/>
          </svg>
        </a>

        <!-- APP VERSION -->
        <div class="settings-row">
          <div class="row-icon">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">App Version</div>
            <div class="row-sub">v1.0.0 (build 1)</div>
          </div>
        </div>

      </div>
    </section>

    <!-- DANGER ZONE -->
    <section class="settings-section">
      <div class="section-title">Danger Zone</div>

      <div class="settings-card">

        <!-- SIGN OUT -->
        <button type="button" class="settings-row link danger" id="logoutBtn">
          <div class="row-icon danger">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Sign Out</div>
            <div class="row-sub">Log out of your account</div>
          </div>

          <svg class="row-arrow" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/>
          </svg>
        </button>

        <!-- DELETE ACCOUNT -->
        <button type="button" class="settings-row link danger" id="deleteBtn">
          <div class="row-icon danger">
            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3"/>
            </svg>
          </div>

          <div class="row-content">
            <div class="row-title">Delete Account</div>
            <div class="row-sub">Permanently remove your account</div>
          </div>

          <svg class="row-arrow" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/>
          </svg>
        </button>

      </div>
    </section>

    <!-- FOOTER -->
    <div class="settings-footer">
      <p>Albarka Data · Made with care in Nigeria 🇳🇬</p>
    </div>

  </main>

  <!-- BOTTOM NAVIGATION -->
  <div id="app-nav"></div>

  <!-- AUTH GUARD -->
  <script src="/js/auth-guard.js"></script>

  <!-- API -->
  <script src="/js/api.js"></script>

  <!-- COMPONENTS -->
  <script type="module" src="/js/components.js"></script>

  <!-- SETTINGS LOGIC -->
  <script type="module" src="/js/settings.js"></script>

</body>
</html>
```