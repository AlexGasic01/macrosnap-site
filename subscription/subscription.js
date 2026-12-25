// /subscription: the logged-in account page. No session -> /login.
(() => {
  const A = window.MSAccount;
  const $ = (id) => document.getElementById(id);
  const STORE_NAMES = { app_store: 'the App Store', mac_app_store: 'the App Store', play_store: 'Google Play', stripe: 'the MacroSnap website', rc_billing: 'the MacroSnap website' };

  $('sign-out').addEventListener('click', A.logout);

  A.requireLogin().then(async (ok) => {
    if (!ok) return;
    $('acct-email').textContent = A.email;
    $('sub-account').hidden = false;

    const s = await A.status();
    if (!s) return location.replace(A.PAGES.login);
    const status = $('plan-status');

    if (s.status === 'active') {
      const when = s.expires_at ? new Date(s.expires_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
      const where = STORE_NAMES[s.store] ? ' through ' + STORE_NAMES[s.store] : '';
      status.innerHTML = '<span class="pill pill-on">Active</span> ';
      status.append('MacroSnap Pro' + where + (when ? (s.will_renew ? '. Renews ' : '. Ends ') + when + '.' : '.'));
      if (s.management_url) { $('plan-portal').href = s.management_url; $('plan-portal').hidden = false; $('plan-manage').hidden = true; }
    } else if (s.status === 'inactive') {
      status.innerHTML = '<span class="pill">No active subscription</span>';
      $('see-plans').hidden = false;
    } else {
      status.textContent = 'Subscribed in the app? Manage it where you bought it.';
    }
  });
})();
