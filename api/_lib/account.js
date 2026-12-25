/* Shared by the /api/subscription-* endpoints.
 *
 * The browser sends the Supabase access_token it got from logging in on
 * /subscription. userFromToken() asks Supabase whose token it is, so every
 * endpoint works out the user from the token alone; the request never carries
 * a user id or email that could be swapped for someone else's.
 */

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function bearer(req) {
  return String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
}

/** The Supabase user for this token, or null if it's missing, expired or fake. */
async function userFromToken(token) {
  if (!token || !SUPABASE_URL || !SERVICE_KEY) return null;
  const r = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + token },
  });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  return u && u.id ? u : null;
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

module.exports = { bearer, userFromToken, send };
