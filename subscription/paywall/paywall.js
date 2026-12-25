// /subscription/paywall: the first thing Manage Subscription shows. No login
// needed to see it. Start My Transformation remembers the plan and asks the
// person to sign up or log in, then carries on to checkout (afterAuth in
// /subscription/auth.js). Logged-in subscribers go to /subscription.
// Plans come from PLANS in /subscription/auth.js.
(() => {
  const A = window.MSAccount;
  const $ = (id) => document.getElementById(id);
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  let selected = (A.PLANS.find((p) => p.selected) || A.PLANS[0]).id;

  function select(id) {
    selected = id;
    for (const b of $('plans').children) b.setAttribute('aria-checked', String(b.dataset.plan === id));
    const p = A.PLANS.find((x) => x.id === id);
    $('pw-billed').textContent = p ? p.billed || '' : '';
  }

  function renderPlans() {
    const box = $('plans');
    box.textContent = '';
    for (const p of A.PLANS) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pw-plan'; b.dataset.plan = p.id;
      b.setAttribute('role', 'radio');
      b.innerHTML = (p.badge ? '<span class="pw-badge"></span>' : '') +
        '<span class="pw-plan-name"></span><span class="pw-plan-price"></span><span class="pw-plan-per"></span>' +
        '<span class="pw-radio">' + CHECK + '</span>';
      if (p.badge) b.querySelector('.pw-badge').textContent = p.badge;
      b.querySelector('.pw-plan-name').textContent = p.name;
      b.querySelector('.pw-plan-price').textContent = p.price;
      b.querySelector('.pw-plan-per').textContent = p.per;
      b.addEventListener('click', () => select(p.id));
      box.appendChild(b);
    }
    select(selected);
  }

  $('pw-cta').addEventListener('click', async () => {
    const cta = $('pw-cta');
    if (cta.disabled) return;
    $('buy-message').textContent = '';
    // Web checkout is switched off: buy in the app instead.
    if (!A.WEB_PURCHASES) { window.open(A.APP_STORE, '_blank', 'noopener'); return; }
    A.setPendingPlan(selected);
    if (!A.loggedIn()) { location.href = A.PAGES.signup; return; }
    cta.disabled = true;
    try {
      if (!(await A.afterAuth())) location.href = A.PAGES.signup;
    } finally {
      cta.disabled = false;
    }
  });

  // Bottom link: Log out when logged in, Log in when not.
  const authLink = $('pw-auth');
  if (A.loggedIn()) { authLink.textContent = 'Log out'; authLink.addEventListener('click', A.logout); }
  else { authLink.textContent = 'Log in'; authLink.addEventListener('click', () => { location.href = A.PAGES.login; }); }

  renderPlans();
  $('paywall').hidden = false;

  // A logged-in subscriber has nothing to buy: send them to their account.
  if (A.loggedIn()) {
    A.status().then((s) => { if (s && s.status === 'active') location.replace(A.PAGES.account); });
  }
})();
