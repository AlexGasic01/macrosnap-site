// /login: log in or create an account, then carry on (see afterAuth in
// /subscription/auth.js). ?mode=signup opens on "Create account".
(() => {
  const A = window.MSAccount;
  const $ = (id) => document.getElementById(id);

  // A plan is only picked on the paywall, after logging in. One left over in
  // this tab (e.g. from an older version of the flow) must not send someone
  // who's just signing in straight to checkout.
  A.clearPendingPlan();
  let mode = new URLSearchParams(location.search).get('mode') === 'signup' ? 'signup' : 'login';
  let email = '';

  const FORMS = ['login-form', 'code-form', 'reset-form', 'newpw-form'];
  function showForm(id) {
    for (const f of FORMS) $(f).hidden = f !== id;
    $('login-message').textContent = '';
    $('login-message').classList.remove('is-ok');
  }

  // Links under the form: whichever of these isn't the current screen.
  function setLinks(items) {
    const sw = $('auth-switch');
    sw.textContent = '';
    items.forEach(([label, m], i) => {
      if (i) sw.append(' \u00b7 ');
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'linkish'; b.textContent = label;
      b.addEventListener('click', () => setMode(m));
      sw.appendChild(b);
    });
  }

  function setMode(m) {
    mode = m;
    if (m === 'reset') {
      $('auth-title').textContent = 'Reset your password';
      showForm('reset-form');
      if (!$('reset-email').value) $('reset-email').value = $('login-email').value;
      setLinks([['Log in', 'login'], ['Create account', 'signup']]);
      return;
    }
    const up = m === 'signup';
    $('auth-title').textContent = up ? 'Create your account' : 'Log in';
    $('auth-submit').textContent = up ? 'Create account' : 'Log in';
    $('login-password').autocomplete = up ? 'new-password' : 'current-password';
    $('login-password').placeholder = up ? 'Password (8+ characters)' : 'Password';
    $('login-password').minLength = up ? 8 : 0;
    showForm('login-form');
    setLinks(up ? [['Log in', 'login'], ['Reset Password', 'reset']] : [['Create account', 'signup'], ['Reset Password', 'reset']]);
  }

  function showCode() {
    $('auth-title').textContent = 'Check your email';
    $('code-email').textContent = email;
    showForm('code-form');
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

  let resetEmail = '';
  onSubmit('reset-form', async () => {
    resetEmail = $('reset-email').value.trim().toLowerCase();
    const r = await A.sendResetCode(resetEmail);
    if (r) return r;
    $('auth-title').textContent = 'Check your email';
    $('reset-sent-to').textContent = resetEmail;
    showForm('newpw-form');
    $('reset-code').value = ''; $('new-password').value = '';
    $('reset-code').focus();
    return null;
  });

  onSubmit('newpw-form', async () => {
    const r = await A.resetPassword(resetEmail, $('reset-code').value, $('new-password').value);
    if (r) return r;
    $('new-password').value = '';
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
