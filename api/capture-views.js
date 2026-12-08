/* ═══════════════════════════════════════════════════════════
   GET/POST /api/capture-views, the view-count capture job

   Run by Vercel Cron. Picks up videos whose counting window has closed
   and whose count has not been recorded, asks Monid for the number, and
   writes it to creator_videos.

   It ONLY ever writes views, and never decides anything. status stays
   'pending' so that accepting or rejecting remains a human act with a
   reason, which is what clause 4.2 requires.

   Deliberately bounded: a batch size, a wall-clock budget, an attempt cap
   and a hard stop on rate limiting. A job that quietly loops is a job
   that quietly spends money and burns a shared allowance.
   ═══════════════════════════════════════════════════════════ */

const monid = require("./_lib/monid.js");
const r2lib = require("./_lib/r2.js");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY;
const CRON_SECRET  = process.env.CRON_SECRET;

const BATCH        = clampInt(process.env.CAPTURE_BATCH, 5, 1, 25);
const BUDGET_MS    = clampInt(process.env.CAPTURE_BUDGET_MS, 40000, 5000, 280000);
const MAX_ATTEMPTS = clampInt(process.env.CAPTURE_MAX_ATTEMPTS, 4, 1, 20);

function clampInt(raw, dflt, lo, hi) {
  const n = parseInt(raw, 10);
  if (isNaN(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}

async function sb(path, init) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, Object.assign({
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      Accept: "application/json",
      "Content-Type": "application/json"
    }
  }, init || {}));
  if (!r.ok) {
    const e = new Error("supabase " + r.status);
    e.body = await r.text().catch(function () { return ""; });
    throw e;
  }
  return r.status === 204 ? null : r.json();
}

function patch(id, fields) {
  return sb("creator_videos?id=eq." + encodeURIComponent(id), {
    method: "PATCH",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      Prefer: "return=minimal"
    },
    body: JSON.stringify(fields)
  });
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  // Vercel Cron sends Authorization: Bearer $CRON_SECRET. Without this the
  // endpoint is a free button for any stranger to spend the Monid balance
  // and exhaust a per-workspace allowance shared by every creator.
  if (CRON_SECRET) {
    const got = String(req.headers.authorization || "");
    if (got !== "Bearer " + CRON_SECRET) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
  } else {
    res.status(500).json({ error: "not_configured", missing: ["CRON_SECRET"] });
    return;
  }

  const missing = [];
  if (!SUPABASE_URL) missing.push("SUPABASE_URL");
  if (!SERVICE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (!process.env.MONID_API_KEY) missing.push("MONID_API_KEY");
  if (missing.length) {
    res.status(500).json({ error: "not_configured", missing: missing });
    return;
  }

  const started = Date.now();
  const out = { looked: 0, captured: 0, failed: 0, skipped: 0, cost: 0, stopped: null, items: [] };

  try {
    // Due = the counting window has closed, nothing recorded yet, and we
    // have not already given up on it. Oldest deadline first, so the video
    // closest to its review deadline is served before a newer one.
    const due = await sb(
      "creator_videos?select=id,code,platform,video_url,posted_at,capture_attempts" +
      "&views=is.null" +
      "&window_closes_at=lte." + encodeURIComponent(new Date().toISOString()) +
      "&capture_attempts=lt." + MAX_ATTEMPTS +
      "&order=review_ends_at.asc&limit=" + BATCH
    );

    out.looked = (due || []).length;

    for (let i = 0; i < (due || []).length; i++) {
      const row = due[i];

      // Leave time for the write; a capture abandoned after the call but
      // before the PATCH would be a charge with nothing to show for it.
      if (Date.now() - started > BUDGET_MS) { out.stopped = "budget"; break; }

      const r = await monid.capture(row.platform, row.video_url, { timeoutMs: 25000 });
      const attempts = (row.capture_attempts || 0) + 1;

      if (r.ok) {
        // The platform's thumbnail URL expires within hours, so the bytes
        // are copied into R2 and the URL is kept only for reference.
        // Cosmetic: storeImage never throws, and null just means no
        // backdrop on that card.
        const thumb = await r2lib.storeImage(row.code, row.id, r.thumbnailUrl);

        await patch(row.id, {
          views: r.views,
          views_source: "monid",
          views_recorded_at: new Date().toISOString(),
          platform_posted_at: r.postedAt,
          thumbnail_url: r.thumbnailUrl,
          thumbnail_key: thumb ? thumb.key : null,
          capture_attempts: attempts,
          capture_last_at: new Date().toISOString(),
          capture_error: null
        });
        out.captured++;
        out.cost += r.cost || 0;
        out.items.push({ id: row.id, views: r.views, cost: r.cost || 0 });
        continue;
      }

      // The shared allowance is spent. Stop the whole batch: the rows stay
      // due and the next tick picks them up. Crucially this attempt is NOT
      // counted against the row, since nothing was wrong with it.
      if (r.reason === "rate_limited") { out.stopped = "rate_limited"; break; }

      // A deleted or private video is a settled fact, not a transient
      // failure: retrying it just spends the shared allowance. Park it at
      // the attempt cap so it stops being picked up, and leave it for a
      // person, clause 4.2 wants a reason given, and "not_found" is
      // evidence for clause 3.3(e), not a decision.
      const dead = r.reason === "not_found" || r.reason === "unsupported" ||
                   r.reason === "bad_url";

      await patch(row.id, {
        capture_attempts: dead ? MAX_ATTEMPTS : attempts,
        capture_last_at: new Date().toISOString(),
        capture_error: r.reason + (r.detail ? ": " + r.detail : "")
      });
      out.failed++;
      out.items.push({ id: row.id, error: r.reason, attempts: attempts });
    }

    res.status(200).json(out);
  } catch (e) {
    res.status(502).json({ error: "upstream", captured: out.captured, cost: out.cost });
  }
};
