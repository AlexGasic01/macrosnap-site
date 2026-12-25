/* Shared account code for /login, /subscription and /subscription/paywall.
 *
 * Auth is Supabase's REST API with the public anon key (the same one that
 * ships in the app; safe in a browser). Never put the service_role key here.
 *
 * The session lives in sessionStorage: it survives a reload and moving
 * between these pages, and ends when the tab closes. Nothing goes in cookies,
 * localStorage or the URL.
 *
 * Web purchasing goes through a RevenueCat Web Purchase Link (RevenueCat
 * Web Billing, paid through Stripe). The link gets the person's Supabase user
 * id appended, so the purchase lands on the same RevenueCat customer the app
 * uses and unlocks Pro there. That relies on the app calling
 * Purchases.logIn(<supabase user id>). See SUBSCRIPTIONS-WEB.md.
 */
(() => {
  const API = 'https://glugytojrxzrlvcaxsnb.supabase.co';
  const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdsdWd5dG9qcnh6cmx2Y2F4c25iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI2NTU3MTAsImV4cCI6MjA4ODIzMTcxMH0.3E6gpywv1rgSemp2LaKKMz3RmZvfTbitAF4HApwwT5A';
  const STORE = 'ms-sub-session';

  // ── Web purchasing (off until checkout is wired up) ──────────────
  // Set false to send the paywall button to the App Store instead.
  // OFF until the app calls Purchases.logIn(<supabase user id>) and that
  // update is out; until then a web purchase would not unlock the app.
  const WEB_PURCHASES = false;
  // RevenueCat > Web > Web Purchase Links. Keep the trailing slash.
  const PURCHASE_LINK = 'https://pay.rev.cat/povivxyxuwbbeucj/';
  // Shown on the paywall. id is the RevenueCat package identifier in the
  // offering behind PURCHASE_LINK; it's passed as ?package_id= so checkout
  // opens on the plan they picked.
  // These are display text only (copied from the app's paywall); the real
  // price is whatever the checkout charges, so keep the two in step.
  //   price + per  -> the big number on the card ("$2.50" "/mo")
  //   billed       -> the line under the button for the selected plan
  //   badge        -> optional pill on top of the card
  //   selected     -> picked when the page opens
  const PLANS = [
    { id: '$rc_monthly', name: 'Monthly', price: '$4.99', per: '/mo', billed: '$4.99 a month' },
    { id: '$rc_annual',  name: 'Yearly',  price: '$2.50', per: '/mo', billed: '$30 a year', badge: '3 DAYS FREE', selected: true },
  ];

  const APP_STORE = 'https://apps.apple.com/us/app/macrosnap-ai-calorie-tracker/id6759880124';
  const PAGES = { login: '/login/', account: '/subscription/', paywall: '/subscription/paywall/' };

  let session = null;   // { access_token, refresh_token, expires_at (s), email }
  try { session = JSON.parse(sessionStorage.getItem(STORE)); } catch { session = null; }
  if (!session || !session.access_token) session = null;

  async function auth(path, body) {
    const res = await fetch(API + '/auth/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, code: data.error_code || data.code || data.error, data };
  }

  function save(d) {
    session = {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
      email: (d.user && d.user.email) || (session && session.email) || '',
    };
    try { sessionStorage.setItem(STORE, JSON.stringify(session)); } catch {}
  }

  function forget() {
    session = null;
    try { sessionStorage.removeItem(STORE); } catch {}
  }

  // Refresh a minute before expiry so API calls never carry a dead token.
  async function fresh() {
    if (!session) return false;
    if (session.expires_at - 60 > Date.now() / 1000) return true;
    try {
      const r = await auth('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
      if (!r.ok || !r.data.access_token) { forget(); return false; }
      save(r.data);
      return true;
    } catch { return false; }
  }

  async function api(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  /** Email + password login. Returns null on success, or a message to show. */
  async function login(email, password) {
    const r = await auth('token?grant_type=password', { email: email.trim().toLowerCase(), password });
    if (r.ok && r.data.access_token) { save(r.data); return null; }
    if (r.code === 'email_not_confirmed') return 'Confirm your email in the app first, then log in here.';
    if (r.status === 429) return 'Too many tries. Please wait a few minutes.';
    if (r.status >= 500) return 'Something went wrong. Please try again.';
    return 'Wrong email or password.';
  }

  function logout() {
    const token = session && session.access_token;
    forget();
    if (token) fetch(API + '/auth/v1/logout', { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + token } }).catch(() => {});
    location.replace(PAGES.login);
  }

  /** { status: "active" | "inactive" | "unknown", ... } or null if logged out. */
  async function status() {
    if (!(await fresh())) return null;
    try {
      const r = await api('/api/subscription-status');
      if (r.status === 401) { forget(); return null; }
      if (r.ok && r.data && r.data.status) return r.data;
    } catch {}
    return { status: 'unknown' };
  }

  /** Where a logged-in person belongs: the paywall only when we KNOW they have
   *  no subscription. "unknown" (RevenueCat not connected, or unreachable)
   *  goes to the account page so a paying customer is never shown a paywall. */
  const homeFor = (s) => (s && s.status === 'inactive' ? PAGES.paywall : PAGES.account);

  /** For pages that need a login: bounce to /login if there's no session. */
  async function requireLogin() {
    if (await fresh()) return true;
    location.replace(PAGES.login);
    return false;
  }

  /** The Supabase user id, read from the access token (it's the JWT "sub"). */
  function userId() {
    try {
      const part = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(atob(part + '==='.slice((part.length + 3) % 4))).sub || null;
    } catch { return null; }
  }

  /** Send the logged-in person to RevenueCat checkout for one package.
   *  Same tab, so they come back logged in when RevenueCat redirects to
   *  /subscription/ after paying. Returns a message to show, or redirects. */
  async function checkout(pkg) {
    if (!(await fresh())) { location.replace(PAGES.login); return null; }
    const id = userId();
    if (!id) return 'Something went wrong. Please log out and in again.';
    location.href = PURCHASE_LINK + encodeURIComponent(id) + (pkg ? '?package_id=' + encodeURIComponent(pkg) : '');
    return null;
  }

  window.MSAccount = {
    PAGES, PLANS, WEB_PURCHASES, APP_STORE,
    get email() { return session ? session.email : ''; },
    loggedIn: () => !!session,
    login, logout, status, homeFor, requireLogin, checkout,
  };
})();
