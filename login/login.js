// /login: email + password, then send the person where they belong
// (paywall if they have no subscription, otherwise the account page).
(() => {
  const A = window.MSAccount;
  const $ = (id) => document.getElementById(id);

  async function goOn() {
    const s = await A.status();
    if (!s) return false;               // session died between steps
    location.replace(A.homeFor(s));
    return true;
  }

  // Already logged in this tab? Skip the form.
  if (A.loggedIn()) {
    $('login-card').classList.add('is-busy');
    goOn().then((ok) => { if (!ok) $('login-card').classList.remove('is-busy'); });
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = $('login-form').querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    $('login-message').textContent = '';
    try {
      const problem = await A.login($('login-email').value, $('login-password').value);
      if (problem) { $('login-message').textContent = problem; return; }
      $('login-password').value = '';
      button.textContent = 'Logging in…';
      if (!(await goOn())) $('login-message').textContent = 'Something went wrong. Please try again.';
    } catch {
      $('login-message').textContent = "Can't connect. Check your internet and try again.";
    } finally {
      button.disabled = false;
    }
  });
})();
