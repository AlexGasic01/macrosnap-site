/* ═══════════════════════════════════════════════════════════
   POST /api/subscription-checkout   (Authorization: Bearer <access_token>)
     { plan: "<plan id from subscription.js PLANS>" }  ->  { url }

   PLACEHOLDER for web purchases. The page sends the logged-in person here
   when they pick a plan, then redirects to the returned url (a Stripe
   Checkout page, or RevenueCat Web Billing).

   It already checks who is logged in. The only part left is creating the
   checkout session: see SUBSCRIPTIONS-WEB.md. Until then it answers 501 and
   the page shows "not available yet".
   ═══════════════════════════════════════════════════════════ */

const { bearer, userFromToken, send } = require("./_lib/account");

module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });

  const user = await userFromToken(bearer(req));
  if (!user) return send(res, 401, { error: "not_signed_in" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  const plan = body && typeof body.plan === "string" ? body.plan : "";
  if (!plan) return send(res, 400, { error: "no_plan" });

  // TODO(web purchases): create the checkout session here and return its url.
  // Tie it to user.id (e.g. Stripe client_reference_id / RevenueCat app user
  // id) so the purchase unlocks the same account in the app.
  return send(res, 501, { error: "not_configured" });
};
