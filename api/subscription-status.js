/* ═══════════════════════════════════════════════════════════
   POST /api/subscription-status   (Authorization: Bearer <access_token>)
     -> { status: "active" | "inactive" | "unknown", trial_eligible, ... }

   Called by /subscription after the person logs in.

   Until REVENUECAT_SECRET_KEY is set in Vercel this always answers
   { status: "unknown" }, and the page falls back to "manage it where you
   bought it" with App Store / Google Play links.

   With the key set, it looks the user up in RevenueCat by their Supabase user
   id. That only works if the app calls Purchases.logIn(<supabase user id>);
   if the app uses a different App User ID, change appUserId below.
   See SUBSCRIPTIONS-WEB.md.
   ═══════════════════════════════════════════════════════════ */

const { bearer, userFromToken, send } = require("./_lib/account");

const RC_KEY = process.env.REVENUECAT_SECRET_KEY;   // secret (sk_...) key, server only

module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });

  const user = await userFromToken(bearer(req));
  if (!user) return send(res, 401, { error: "not_signed_in" });

  if (!RC_KEY) return send(res, 200, { status: "unknown" });

  const appUserId = user.id;
  try {
    const r = await fetch("https://api.revenuecat.com/v1/subscribers/" + encodeURIComponent(appUserId), {
      headers: { Authorization: "Bearer " + RC_KEY, Accept: "application/json" },
    });
    if (!r.ok) return send(res, 200, { status: "unknown" });
    const sub = ((await r.json()) || {}).subscriber || {};

    const now = Date.now();
    const live = (d) => !d || Date.parse(d) > now;

    // Free trial only for people who have never bought anything, matching
    // RevenueCat's "Trial & intro eligibility: Has never made any purchase"
    // on the yearly product. RevenueCat keeps expired purchases, so any
    // subscription (any product, any store, trial or paid) or one-time
    // purchase on record means no trial.
    const trial_eligible = !Object.keys(sub.subscriptions || {}).length
      && !Object.keys(sub.non_subscriptions || {}).length;

    const active = Object.entries(sub.entitlements || {}).filter(([, e]) => live(e.expires_date));
    if (!active.length) return send(res, 200, { status: "inactive", subscriptions: [], trial_eligible });

    // Every active subscription, one per store, so someone subscribed both in
    // the app and on the website sees both.
    const subs = Object.entries(sub.subscriptions || {})
      .filter(([, p]) => live(p.expires_date) && !p.refunded_at)
      .map(([product, p]) => ({
        product,
        store: p.store || null,                      // app_store | play_store | stripe | rc_billing | promotional | ...
        expires_at: p.expires_date || null,
        will_renew: !p.unsubscribe_detected_at,
      }));

    // An entitlement can be active with no matching subscription (e.g. a
    // lifetime or promotional grant): still report it.
    if (!subs.length) {
      const [, ent] = active[0];
      subs.push({ product: ent.product_identifier, store: null, expires_at: ent.expires_date || null, will_renew: false });
    }

    send(res, 200, {
      status: "active",
      subscriptions: subs,
      trial_eligible,
      // Kept for older callers: the first subscription's details.
      product: subs[0].product,
      store: subs[0].store,
      expires_at: subs[0].expires_at,
      will_renew: subs[0].will_renew,
      management_url: sub.management_url || null,
    });
  } catch (e) {
    console.error("[subscription-status]", e.message);
    send(res, 200, { status: "unknown" });
  }
};
