/* ═══════════════════════════════════════════════════════════
   POST /api/creator-stats   { token }  ->  one creator's own row

   Runs on Vercel, server-side, holding the service role key. It exists
   because public.referral has RLS on with no policies: the anon key cannot
   read it at all, so the browser can never talk to Supabase directly.

   The browser sends a TOKEN, never a code. The code is resolved from the
   token here, so nobody can ask for a code that isn't theirs, codes are
   public (creators post them), tokens are not.

   Never returns note, sandbox_purchases or the gross revenue_usd. They are
   not even selected, so they cannot leak through a log or an error path.
   ═══════════════════════════════════════════════════════════ */

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Influencer-safe columns only.
const FIELDS = [
  "code", "name", "active", "commission_pct",
  "code_inputs", "purchases", "conversion_pct",
  "net_revenue_usd", "commission_usd",
  "last_input_at", "last_purchase_at", "created_at"
].join(",");

async function sb(path) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      Accept: "application/json"
    }
  });
  if (!r.ok) throw new Error("supabase " + r.status);
  return r.json();
}

// PostgREST serialises numeric as a STRING ("1139.62"), so every numeric
// column is converted here and the page never has to remember to. null is
// preserved rather than becoming 0, a missing figure is not a zero one.
function n(v) {
  return v === null || v === undefined ? null : Number(v);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (!SUPABASE_URL || !SERVICE_KEY) {
    // Names only, never values, enough to fix it without leaking anything.
    // Env is read at module load, so a variable added in Vercel after the
    // last build won't appear until a redeploy.
    var missing = [];
    if (!SUPABASE_URL) missing.push("SUPABASE_URL");
    if (!SERVICE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");
    res.status(500).json({ error: "not_configured", missing: missing });
    return;
  }

  let token = "";
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    token = String(body.token || "");
  } catch (e) {
    // Malformed body leaves the token empty, which fails the check below.
  }

  // Shape check before touching the database, so a junk token costs nothing.
  if (!/^[a-f0-9]{32,128}$/i.test(token)) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  try {
    const found = await sb(
      "creator_tokens?select=code,revoked_at&token=eq." +
      encodeURIComponent(token) + "&limit=1"
    );
    const link = found[0];

    // Same 404 for unknown and revoked: a caller learns nothing either way.
    if (!link || link.revoked_at) {
      res.status(404).json({ error: "not_found" });
      return;
    }

    const rows = await sb(
      "referral?select=" + encodeURIComponent(FIELDS) +
      "&code=eq." + encodeURIComponent(link.code) + "&limit=1"
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: "not_found" });
      return;
    }

    // ── What the creator is actually owed ──────────────────
    // Lifetime earnings are affiliate commission PLUS every accepted
    // video's frozen earnings. Pending videos are not decided yet and
    // rejected ones earn nothing under clause 4.2, so neither counts.
    //
    // Without this the Earnings tile read commission_usd alone, so a
    // creator paid per view saw $0.00 however much their videos made.
    let videoUsd = 0, paidUsd = 0, payouts = [];
    try {
      const vids = await sb(
        "creator_videos?select=earnings_usd&status=eq.accepted&code=eq." +
        encodeURIComponent(link.code) + "&limit=2000"
      );
      videoUsd = (vids || []).reduce(function (t, v) { return t + (Number(v.earnings_usd) || 0); }, 0);
    } catch (e) { /* table absent: affiliate-only figures still stand */ }

    try {
      // `note` is internal and is not even selected, so it cannot leak
      // through a log or an error path.
      const outs = await sb(
        "creator_payouts?select=paid_at,amount_usd,method,reference&code=eq." +
        encodeURIComponent(link.code) + "&order=paid_at.desc&limit=2000"
      );
      paidUsd = (outs || []).reduce(function (t, p) { return t + (Number(p.amount_usd) || 0); }, 0);
      payouts = (outs || []).map(function (p) {
        return {
          paid_at: p.paid_at,
          amount_usd: n(p.amount_usd),
          method: p.method || null,
          reference: p.reference || null
        };
      });
    } catch (e) { /* table absent: nothing has been paid, so nothing deducted */ }

    const lifetime = (n(row.commission_usd) || 0) + videoUsd;
    // Never below zero: an overpayment is ours to sort out, not a debt to
    // show a creator.
    const available = Math.max(0, lifetime - paidUsd);

    res.status(200).json({
      code:             row.code,
      lifetime_usd:     Math.round(lifetime * 100) / 100,
      available_usd:    Math.round(available * 100) / 100,
      paid_out_usd:     Math.round(paidUsd * 100) / 100,
      payouts:          payouts,
      video_usd:        Math.round(videoUsd * 100) / 100,
      name:             row.name,
      active:           row.active,
      commission_pct:   n(row.commission_pct),
      code_inputs:      n(row.code_inputs),
      purchases:        n(row.purchases),
      conversion_pct:   n(row.conversion_pct),
      net_revenue_usd:  n(row.net_revenue_usd),
      commission_usd:   n(row.commission_usd),
      last_input_at:    row.last_input_at,
      last_purchase_at: row.last_purchase_at,
      created_at:       row.created_at
    });
  } catch (e) {
    // Deliberately opaque: upstream detail belongs in the Vercel log, not in
    // a response a stranger can poke at.
    res.status(502).json({ error: "upstream" });
  }
};
