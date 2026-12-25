// /subscription: the logged-in account page. One row per active
// subscription ("Apple Subscription  Active  Manage"). No session -> /login.
(() => {
  const A = window.MSAccount;
  const $ = (id) => document.getElementById(id);

  const APPLE = 'https://apps.apple.com/account/subscriptions';
  const GOOGLE = 'https://play.google.com/store/account/subscriptions';
  const STORES = {
    app_store: ['Apple Subscription', APPLE],
    mac_app_store: ['Apple Subscription', APPLE],
    play_store: ['Google Play Subscription', GOOGLE],
    stripe: ['Website Subscription', 'portal'],
    rc_billing: ['Website Subscription', 'portal'],
    promotional: ['Promotional Subscription', null],
  };
  const date = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  function row(label, state, on, link) {
    const r = document.createElement('div');
    r.className = 'acct-row';
    const l = document.createElement('span'); l.className = 'acct-label'; l.textContent = label;
    const p = document.createElement('span'); p.className = 'pill' + (on ? ' pill-on' : ''); p.textContent = state;
    r.append(l, p);
    if (link) {
      const a = document.createElement('a');
      a.className = 'acct-link'; a.textContent = link.text; a.href = link.href;
      if (/^https?:/.test(link.href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      r.appendChild(a);
    }
    return r;
  }

  $('sign-out').addEventListener('click', A.logout);

  A.requireLogin().then(async (ok) => {
    if (!ok) return;
    $('acct-email').textContent = A.email;
    $('sub-account').hidden = false;

    const s = await A.status();
    if (!s) return location.replace(A.PAGES.login);
    const box = $('plan-rows');
    box.textContent = '';

    if (s.status === 'active') {
      const subs = s.subscriptions && s.subscriptions.length ? s.subscriptions : [s];
      for (const sub of subs) {
        const [label, manage] = STORES[sub.store] || ['Subscription', null];
        const state = !sub.will_renew && sub.expires_at ? 'Active until ' + date(sub.expires_at) : 'Active';
        const href = manage === 'portal' ? s.management_url : manage;
        box.appendChild(row(label, state, true, href ? { text: 'Manage', href } : null));
      }
    } else if (s.status === 'inactive') {
      box.appendChild(row('Subscription', 'Not active', false, { text: 'See plans', href: A.PAGES.paywall }));
    } else {
      box.appendChild(row('Subscription', 'Unavailable', false, null));
    }
  });
})();
