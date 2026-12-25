// /subscription/paywall: shown after login when the person has no active
// subscription. No session -> /login; already subscribed -> /subscription.
(() => {
  const A = window.MSAccount;
  const $ = (id) => document.getElementById(id);

  $('pw-signout').addEventListener('click', A.logout);

  function renderPlans() {
    const box = $('plans');
    box.textContent = '';
    for (const p of A.PLANS) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'plan'; b.dataset.plan = p.id;
      b.innerHTML = '<span class="plan-name"></span><span class="plan-price"></span><span class="plan-note"></span>';
      b.querySelector('.plan-name').textContent = p.name;
      b.querySelector('.plan-price').textContent = p.price ? p.price + ' ' + p.per : p.per;
      b.querySelector('.plan-note').textContent = p.note;
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        $('buy-message').textContent = '';
        const problem = await A.checkout(p.id);
        if (problem) $('buy-message').textContent = problem;
        b.disabled = false;
      });
      box.appendChild(b);
    }
  }

  A.requireLogin().then(async (ok) => {
    if (!ok) return;
    $('pw-email').textContent = A.email;
    if (A.WEB_PURCHASES) { renderPlans(); $('pw-web').hidden = false; }
    else $('pw-app').hidden = false;
    $('paywall').hidden = false;

    // Someone who subscribed meanwhile (or opened this page directly) goes
    // to their account page instead.
    const s = await A.status();
    if (!s) return location.replace(A.PAGES.login);
    if (s.status === 'active') location.replace(A.PAGES.account);
  });
})();
