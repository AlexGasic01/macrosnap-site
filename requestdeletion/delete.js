// Account deletion for /requestdeletion.
// 1. POST /auth/v1/otp emails a 6-digit code (create_user: false, so a typo
//    never creates an account).
// 2. POST /auth/v1/verify swaps the code for an access_token.
// 3. POST /functions/v1/delete-account with that token deletes its account.
// KEY is Supabase's public anon key, the same one that ships in the app; it is
// safe in a browser. Never put the service_role key here.
// The token lives only in this closure: never in storage, cookies or the URL.
(() => {
  const API = 'https://glugytojrxzrlvcaxsnb.supabase.co';
  const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdsdWd5dG9qcnh6cmx2Y2F4c25iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI2NTU3MTAsImV4cCI6MjA4ODIzMTcxMH0.3E6gpywv1rgSemp2LaKKMz3RmZvfTbitAF4HApwwT5A';
  const $ = (id) => document.getElementById(id);
  let email = '';
  // Kept after the code is accepted: a code works once, so if the deletion
  // itself fails, trying again must not send the same code a second time.
  let token = null;

  async function post(path, body, bearer = KEY) {
    const res = await fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + bearer },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, code: data.error_code || data.code || data.error, data };
  }

  function show(step) {
    for (const s of ['email', 'code', 'done']) $('step-' + s).hidden = s !== step;
    $('message').textContent = '';
  }

  // One request at a time, with the button disabled while it runs.
  function onSubmit(form, task) {
    $(form).addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = $(form).querySelector('button');
      if (button.disabled) return;
      button.disabled = true;
      $('message').textContent = '';
      try {
        const problem = await task();
        if (problem) $('message').textContent = problem;
      } catch {
        $('message').textContent = "Can't connect. Check your internet and try again.";
      } finally {
        button.disabled = false;
      }
    });
  }

  onSubmit('email-form', async () => {
    email = $('email').value.trim().toLowerCase();
    const r = await post('/auth/v1/otp', { email, create_user: false });
    if (r.status === 429) return 'Please wait a minute before asking for another code.';
    // otp_disabled means there's no such account. Don't say so: it would let
    // anyone check who uses MacroSnap.
    if (!r.ok && r.code !== 'otp_disabled') return 'Something went wrong. Please try again.';
    token = null;
    $('code').value = '';
    $('code').readOnly = false;
    $('sent-to').textContent = email;
    show('code');
    $('code').focus();
  });

  onSubmit('code-form', async () => {
    if (!token) {
      const v = await post('/auth/v1/verify', { type: 'email', email, token: $('code').value.trim() });
      if (v.status === 429) return 'Too many tries. Please wait a few minutes.';
      if (v.status >= 500) return 'Something went wrong. Please try again.';
      if (!v.ok || !v.data.access_token) return 'That code is wrong or has expired.';
      token = v.data.access_token;
      $('code').readOnly = true;
    }
    const d = await post('/functions/v1/delete-account', {}, token);
    if (!d.ok || !d.data.deleted) return "We couldn't delete your account. Please try again, or contact support.";
    token = null;
    show('done');
  });

  $('start-over').addEventListener('click', () => show('email'));
})();
