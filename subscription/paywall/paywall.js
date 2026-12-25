// /subscription/paywall: shown after login when the person has no active
// subscription. No session -> /login; already subscribed -> /subscription.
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
    // Web checkout isn't wired up yet: buy in the app instead.
    if (!A.WEB_PURCHASES) { window.open(A.APP_STORE, '_blank', 'noopener'); return; }
    cta.disabled = true;
    const problem = await A.checkout(selected);
    if (problem) $('buy-message').textContent = problem;
    cta.disabled = false;
  });

  $('pw-signout').addEventListener('click', A.logout);

  A.requireLogin().then(async (ok) => {
    if (!ok) return;
    renderPlans();
    $('paywall').hidden = false;

    // Someone who subscribed meanwhile (or opened this page directly) goes
    // to their account page instead.
    const s = await A.status();
    if (!s) return location.replace(A.PAGES.login);
    if (s.status === 'active') location.replace(A.PAGES.account);
  });
})();
