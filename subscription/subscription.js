/* /subscription: log in with email + password, see and manage the plan.
 *
 * Auth is Supabase's REST API with the public anon key (the same one that
 * ships in the app; safe in a browser). Never put the service_role key here.
 *
 * The session lives in sessionStorage, so it survives a reload but ends when
 * the tab closes. Nothing goes in cookies, localStorage or the URL.
 *
 * Web purchasing: set WEB_PURCHASES to true and fill in PLANS once
 * /api/subscription-checkout creates real checkout sessions
 * (see SUBSCRIPTIONS-WEB.md).
 */
(() => {
  const API = 'https://glugytojrxzrlvcaxsnb.supabase.co';
  const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdsdWd5dG9qcnh6cmx2Y2F4c25iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI2NTU3MTAsImV4cCI6MjA4ODIzMTcxMH0.3E6gpywv1rgSemp2LaKKMz3RmZvfTbitAF4HApwwT5A';
  const STORE = 'ms-sub-session';

  // ── Web purchasing (off until checkout is wired up) ──────────────
  const WEB_PURCHASES = false;
  // id is what /api/subscription-checkout receives. Fill in real names and
  // prices to match what you sell; nothing here is charged by itself.
  const PLANS = [
    { id: 'monthly', name: 'Monthly', price: '', per: 'per month', note: '' },
    { id: 'yearly',  name: 'Yearly',  price: '', per: 'per year',  note: '' },
  ];

  const $ = (id) => document.getElementById(id);
  let session = null;   // { access_token, refresh_token, expires_at (s), email }

  async function auth(path, body) {
    const res = await fetch(API + '/auth/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, code: data.error_code || data.code || data.error, data };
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
    const r = await auth('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
    if (!r.ok || !r.data.access_token) { forget(); return false; }
    save(r.data);
    return true;
  }

  function showLogin(msg) {
    $('sub-account').hidden = true;
    $('sub-login').hidden = false;
    $('login-message').textContent = msg || '';
  }

  async function showAccount() {
    $('sub-login').hidden = true;
    $('sub-account').hidden = false;
    $('acct-email').textContent = session.email;
    renderPlans();
    await loadStatus();
  }

  // ── Subscription status ─────────────────────────────────────────
  const STORE_NAMES = { app_store: 'the App Store', mac_app_store: 'the App Store', play_store: 'Google Play', stripe: 'the MacroSnap website', rc_billing: 'the MacroSnap website' };

  async function loadStatus() {
    const status = $('plan-status'), manage = $('plan-manage'), portal = $('plan-portal');
    portal.hidden = true; manage.hidden = false;
    status.textContent = 'Checking your subscription…';
    let s = { status: 'unknown' };
    try {
      if (await fresh()) {
        const r = await api('/api/subscription-status');
        if (r.status === 401) { forget(); return showLogin('Your session ended. Please log in again.'); }
        if (r.ok) s = r.data;
      }
    } catch {}

    if (s.status === 'active') {
      const when = s.expires_at ? new Date(s.expires_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
      const where = STORE_NAMES[s.store] ? ' through ' + STORE_NAMES[s.store] : '';
      status.innerHTML = '<span class="pill pill-on">Active</span> ';
      status.append('MacroSnap Pro' + where + (when ? (s.will_renew ? '. Renews ' : '. Ends ') + when + '.' : '.'));
      if (s.management_url) { portal.href = s.management_url; portal.hidden = false; manage.hidden = true; }
      $('buy').hidden = true;
    } else if (s.status === 'inactive') {
      status.innerHTML = '<span class="pill">No active subscription</span>';
    } else {
      status.textContent = 'Subscribed in the app? Manage it where you bought it.';
    }
  }

  // ── Web purchasing ──────────────────────────────────────────────
  function renderPlans() {
    if (!WEB_PURCHASES) { $('buy').hidden = true; return; }
    $('buy').hidden = false;
    const box = $('plans');
    box.textContent = '';
    for (const p of PLANS) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'plan'; b.dataset.plan = p.id;
      b.innerHTML = '<span class="plan-name"></span><span class="plan-price"></span><span class="plan-note"></span>';
      b.querySelector('.plan-name').textContent = p.name;
      b.querySelector('.plan-price').textContent = p.price ? p.price + ' ' + p.per : p.per;
      b.querySelector('.plan-note').textContent = p.note;
      b.addEventListener('click', () => checkout(p.id, b));
      box.appendChild(b);
    }
  }

  async function checkout(plan, button) {
    if (button.disabled) return;
    button.disabled = true;
    $('buy-message').textContent = '';
    try {
      if (!(await fresh())) return showLogin('Your session ended. Please log in again.');
      const r = await api('/api/subscription-checkout', { plan });
      if (r.ok && r.data.url) { window.location.href = r.data.url; return; }
      if (r.status === 401) { forget(); return showLogin('Your session ended. Please log in again.'); }
      $('buy-message').textContent = r.status === 501 ? "Buying on the website isn't available yet." : 'Something went wrong. Please try again.';
    } catch {
      $('buy-message').textContent = "Can't connect. Check your internet and try again.";
    } finally {
      button.disabled = false;
    }
  }

  // ── Log in / out ────────────────────────────────────────────────
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = $('login-form').querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    $('login-message').textContent = '';
    try {
      const email = $('login-email').value.trim().toLowerCase();
      const r = await auth('token?grant_type=password', { email, password: $('login-password').value });
      if (r.ok && r.data.access_token) {
        save(r.data);
        $('login-password').value = '';
        await showAccount();
      } else if (r.code === 'email_not_confirmed') {
        $('login-message').textContent = 'Confirm your email in the app first, then log in here.';
      } else if (r.status === 429) {
        $('login-message').textContent = 'Too many tries. Please wait a few minutes.';
      } else if (r.status >= 500) {
        $('login-message').textContent = 'Something went wrong. Please try again.';
      } else {
        $('login-message').textContent = 'Wrong email or password.';
      }
    } catch {
      $('login-message').textContent = "Can't connect. Check your internet and try again.";
    } finally {
      button.disabled = false;
    }
  });

  $('sign-out').addEventListener('click', () => {
    const token = session && session.access_token;
    forget();
    showLogin();
    if (token) fetch(API + '/auth/v1/logout', { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + token } }).catch(() => {});
  });

  // ── Start ───────────────────────────────────────────────────────
  try { session = JSON.parse(sessionStorage.getItem(STORE)); } catch { session = null; }
  if (session && session.access_token) {
    fresh().then((ok) => (ok ? showAccount() : showLogin())).catch(() => showLogin());
  } else {
    showLogin();
  }
})();
