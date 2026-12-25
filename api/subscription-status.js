/* ═══════════════════════════════════════════════════════════
   POST /api/subscription-status   (Authorization: Bearer <access_token>)
     -> { status: "active" | "inactive" | "unknown", ... }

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
    const active = Object.entries(sub.entitlements || {})
      .filter(([, e]) => !e.expires_date || Date.parse(e.expires_date) > now);
    if (!active.length) return send(res, 200, { status: "inactive" });

    // Pick the entitlement that lasts longest, then describe its product.
    active.sort((a, b) => (Date.parse(b[1].expires_date) || Infinity) - (Date.parse(a[1].expires_date) || Infinity));
    const [, ent] = active[0];
    const p = (sub.subscriptions || {})[ent.product_identifier] || {};
    send(res, 200, {
      status: "active",
      product: ent.product_identifier,
      store: p.store || null,                        // app_store | play_store | stripe | rc_billing | ...
      expires_at: ent.expires_date || null,
      will_renew: !p.unsubscribe_detected_at,
      management_url: sub.management_url || null,
    });
  } catch (e) {
    console.error("[subscription-status]", e.message);
    send(res, 200, { status: "unknown" });
  }
};
