// /login: log in or create an account, then carry on (see afterAuth in
// /subscription/auth.js). ?mode=signup opens on "Create account".
(() => {
  const A = window.MSAccount;
  const $ = (id) => document.getElementById(id);
  let mode = new URLSearchParams(location.search).get('mode') === 'signup' ? 'signup' : 'login';
  let email = '';

  function setMode(m) {
    mode = m;
    const up = m === 'signup';
    $('auth-title').textContent = up ? 'Create your account' : 'Log in';
    $('auth-submit').textContent = up ? 'Create account' : 'Log in';
    $('login-password').autocomplete = up ? 'new-password' : 'current-password';
    $('login-password').placeholder = up ? 'Password (8+ characters)' : 'Password';
    $('login-password').minLength = up ? 8 : 0;
    $('login-form').hidden = false;
    $('code-form').hidden = true;
    $('login-message').textContent = '';
    const sw = $('auth-switch');
    sw.textContent = up ? 'Already have an account? ' : "Don't have an account? ";
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'linkish';
    b.textContent = up ? 'Log in' : 'Create one';
    b.addEventListener('click', () => setMode(up ? 'login' : 'signup'));
    sw.appendChild(b);
  }

  function showCode() {
    $('auth-title').textContent = 'Check your email';
    $('code-email').textContent = email;
    $('login-form').hidden = true;
    $('code-form').hidden = false;
    $('auth-switch').textContent = '';
    $('code').value = '';
    $('code').focus();
  }

  async function carryOn() {
    if (!(await A.afterAuth())) $('login-message').textContent = 'Something went wrong. Please try again.';
  }

  // One request at a time, with the button disabled while it runs.
  function onSubmit(form, task) {
    $(form).addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = $(form).querySelector('button[type=submit]');
      if (button.disabled) return;
      button.disabled = true;
      $('login-message').textContent = '';
      $('login-message').classList.remove('is-ok');
      try {
        const problem = await task();
        if (problem) $('login-message').textContent = problem;
      } catch {
        $('login-message').textContent = "Can't connect. Check your internet and try again.";
      } finally {
        button.disabled = false;
      }
    });
  }

  onSubmit('login-form', async () => {
    email = $('login-email').value.trim().toLowerCase();
    const password = $('login-password').value;
    const r = mode === 'signup' ? await A.signup(email, password) : await A.login(email, password);
    if (r === A.CONFIRM) {
      // Logging in to an unconfirmed account: send a fresh code first.
      if (mode === 'login') { const p = await A.resendCode(email); if (p) return p; }
      $('login-password').value = '';
      showCode();
      return null;
    }
    if (r) return r;
    $('login-password').value = '';
    await carryOn();
    return null;
  });

  onSubmit('code-form', async () => {
    const r = await A.verifyCode(email, $('code').value);
    if (r) return r;
    await carryOn();
    return null;
  });

  $('code-resend').addEventListener('click', async () => {
    const m = $('login-message');
    const problem = await A.resendCode(email).catch(() => "Can't connect. Check your internet and try again.");
    m.textContent = problem || 'New code sent.';
    m.classList.toggle('is-ok', !problem);
  });
  $('code-back').addEventListener('click', () => setMode(mode));

  setMode(mode);

  // Already logged in this tab? Skip the form.
  if (A.loggedIn()) {
    $('login-card').classList.add('is-busy');
    A.afterAuth().then((ok) => { if (!ok) $('login-card').classList.remove('is-busy'); });
  }
})();
