// /subscription/paywall: shown after sign up / log in when the account has no
// active subscription. Logged out -> sign up; subscribers -> /subscription.
// Start My Transformation goes straight to checkout for the picked plan.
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

  // Logged out: sign up / log in first; they come back here afterwards if
  // they have no subscription.
  if (!A.loggedIn()) { location.replace(A.PAGES.signup); return; }

  $('pw-cta').addEventListener('click', async () => {
    const cta = $('pw-cta');
    if (cta.disabled) return;
    $('buy-message').textContent = '';
    // Web checkout is switched off: buy in the app instead.
    if (!A.WEB_PURCHASES) { window.open(A.APP_STORE, '_blank', 'noopener'); return; }
    cta.disabled = true;
    try {
      A.setPendingPlan(selected);
      if (!(await A.afterAuth())) location.replace(A.PAGES.signup);
    } finally {
      cta.disabled = false;
    }
  });

  $('pw-auth').textContent = 'Log out';
  $('pw-auth').addEventListener('click', A.logout);

  // The button waits for the status check, so nobody who's had the trial
  // can tap through to it before we know.
  $('pw-cta').disabled = true;
  renderPlans();
  $('paywall').hidden = false;

  A.status().then((s) => {
    // Subscribed meanwhile, or opened this page directly: go to the account page.
    if (!s) return location.replace(A.PAGES.signup);
    if (s.status === 'active') return location.replace(A.PAGES.account);
    // Had the yearly trial before: same plan, no trial.
    if (s.trial_eligible === false) {
      for (const p of A.PLANS) {
        if (!p.noTrial) continue;
        const was = p.id;
        if (p.noTrial.id) p.id = p.noTrial.id;
        p.badge = p.noTrial.badge;
        if (selected === was) selected = p.id;
      }
      renderPlans();
    }
    $('pw-cta').disabled = false;
  });
})();
