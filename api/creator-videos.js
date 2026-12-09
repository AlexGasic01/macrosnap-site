/* ═══════════════════════════════════════════════════════════
   POST /api/creator-videos   { token, action }

     action "list"    -> that creator's own videos, newest first
     action "submit"  -> { url, platform, postedAt } records a new one

   Same trust model as /api/creator-stats: the browser sends a TOKEN, the
   code is resolved from it server-side, and public.creator_videos is
   reachable only with the service role key, which never leaves Vercel.

   What a creator can do here is deliberately narrow: submit a link, and
   read back what was recorded. Views, acceptance and rejection are
   MacroSnap's to write, never the creator's, see CREATOR-VIDEOS.md §2.
   ═══════════════════════════════════════════════════════════ */

require("../lib/agreement-engine.js");   // defines globalThis.MS

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY;

const PLATFORMS = ["tiktok", "reels", "shorts"];

// Fields the creator may see. reject_reason is included because clause 4.2
// requires the reason to be given to them. views_source is not: how we got
// the number is ours.
const FIELDS = [
  "id", "video_url", "platform", "posted_at", "submitted_at",
  "window_closes_at", "review_ends_at", "counts_for_quota",
  "view_window_days", "review_days", "video_file_key", "thumbnail_key",
  "views", "status", "reject_reason", "earnings_usd", "decided_at"
].join(",");

const MAX_PER_CREATOR = 500;          // a sane ceiling on one list response
const MAX_FILE_BYTES = parseInt(process.env.R2_MAX_FILE_BYTES, 10) || 200 * 1024 * 1024;
const SUBMIT_GRACE_MIN = 5;           // clock skew allowance on postedAt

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
    const err = new Error("supabase " + r.status);
    err.status = r.status;
    err.body = await r.text().catch(function () { return ""; });
    throw err;
  }
  return r.status === 204 ? null : r.json();
}

// PostgREST serialises numeric as a STRING. null is preserved rather than
// becoming 0, "not looked up yet" is not "nobody watched it".
function n(v) {
  return v === null || v === undefined ? null : Number(v);
}

/* ── The creator's own terms ───────────────────────────────
   The View Counting Window and Review Period are per-creator. They are
   frozen onto the row at submission, so that changing a creator's terms
   later cannot move a deadline that has already passed. */

async function termsFor(code) {
  const d = (globalThis.MS && globalThis.MS.DEFAULTS) || {};
  const fallback = {
    viewWindow: Number(d.viewWindow) || 1,
    reviewDays: Number(d.reviewDays) || 2,
    ratePer1k: null,
    payModel: null
  };
  try {
    const rows = await sb(
      "creator_agreements?select=terms&referral_code=eq." +
      encodeURIComponent(code) + "&limit=1"
    );
    const t = rows[0] && rows[0].terms;
    if (!t) return fallback;
    // The per-view rate, so the page can show a running figure before a
    // decision freezes one. null where the creator is not paid per view
    // (affiliate-only), and the page then leads on views instead.
    const rate = Number(t.ratePer1k);
    // "video" is the old spelling of affiliate, the same normalisation the
    // agreement engine does. Anything unrecognised goes out as null and
    // the page works the pay model out from which figures it actually has.
    let model = String(t.payModel || "").toLowerCase();
    if (model === "video") model = "affiliate";
    if (["view", "affiliate", "hybrid"].indexOf(model) < 0) model = null;
    return {
      viewWindow: t.viewWindow === undefined || t.viewWindow === null
        ? fallback.viewWindow : Math.max(0, parseInt(t.viewWindow, 10) || 0),
      reviewDays: t.reviewDays === undefined || t.reviewDays === null
        ? fallback.reviewDays : Math.max(0, parseInt(t.reviewDays, 10) || 0),
      ratePer1k: isFinite(rate) && rate > 0 ? rate : null,
      payModel: model
    };
  } catch (e) {
    // No linked agreement, or the column is not there yet: the defaults are
    // what a creator whose terms omit these keys is on anyway.
    return fallback;
  }
}

/* ── Validation ─────────────────────────────────────────── */

function checkUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return { error: "missing_url" };
  if (s.length > 500) return { error: "url_too_long" };
  let u;
  try { u = new URL(s); } catch (e) { return { error: "bad_url" }; }
  if (u.protocol !== "https:") return { error: "bad_url" };
  if (!u.hostname || u.hostname.indexOf(".") === -1) return { error: "bad_url" };
  return { url: u.toString() };
}

// Clause 3.4: the link is submitted within 24 hours of posting. Enforcing
// it here rather than only in the contract keeps the window honest, a
// later submission would otherwise extend the counting window.
function checkPostedAt(raw) {
  const t = Date.parse(raw);
  if (isNaN(t)) return { error: "bad_posted_at" };
  const now = Date.now();
  if (t > now + SUBMIT_GRACE_MIN * 60000) return { error: "posted_in_future" };
  if (now - t > 24 * 3600000) return { error: "too_late" };
  return { postedAt: new Date(t) };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (!SUPABASE_URL || !SERVICE_KEY) {
    const missing = [];
    if (!SUPABASE_URL) missing.push("SUPABASE_URL");
    if (!SERVICE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");
    res.status(500).json({ error: "not_configured", missing: missing });
    return;
  }

  let body = {};
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
  } catch (e) { /* leaves body empty, which fails the token check */ }

  const token = String(body.token || "");
  if (!/^[a-f0-9]{32,128}$/i.test(token)) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  try {
    // Same 404 for unknown and revoked: a caller learns nothing either way.
    const found = await sb(
      "creator_tokens?select=code,revoked_at&token=eq." +
      encodeURIComponent(token) + "&limit=1"
    );
    const link = found[0];
    if (!link || link.revoked_at) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const code = link.code;

    /* ── upload-url ─────────────────────────────────────
       Hands back a presigned PUT so the browser can send the file
       STRAIGHT to R2. It has to go direct: a Vercel function body caps
       out around 4.5 MB and a video is bigger than that.

       The URL is bound to one key, one content type and one exact byte
       count, so it cannot be reused to upload something else or
       something larger. It is only issued after the token check above,
       and the key is namespaced by the creator's own code. */

    if (body.action === "upload-url") {
      const cfg = {
        accountId: process.env.R2_ACCOUNT_ID,
        bucket: process.env.R2_BUCKET,
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
      };
      const absent = Object.keys(cfg).filter(function (k) { return !cfg[k]; });
      if (absent.length) {
        res.status(503).json({ error: "uploads_unavailable" });
        return;
      }

      const size = parseInt(body.size, 10);
      if (!isFinite(size) || size <= 0) { res.status(422).json({ error: "bad_size" }); return; }
      if (size > MAX_FILE_BYTES) {
        res.status(422).json({ error: "file_too_large", max_bytes: MAX_FILE_BYTES });
        return;
      }
      const type = String(body.contentType || "");
      if (!/^video\/[a-z0-9.+-]{1,40}$/i.test(type)) {
        res.status(422).json({ error: "bad_content_type" });
        return;
      }

      const r2 = require("./_lib/r2.js");
      const key = r2.objectKey(code, body.filename);
      let signed;
      try {
        signed = r2.presignPut({
          accountId: cfg.accountId, bucket: cfg.bucket, key: key,
          accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey,
          contentType: type, contentLength: size, expiresIn: 900
        });
      } catch (e) {
        res.status(500).json({ error: "not_configured" });
        return;
      }
      res.status(200).json({ url: signed.url, headers: signed.headers, key: key });
      return;
    }

    /* ── submit ─────────────────────────────────────────── */

    if (body.action === "submit") {
      const u = checkUrl(body.url);
      if (u.error) { res.status(422).json({ error: u.error }); return; }

      const platform = String(body.platform || "").toLowerCase();
      if (PLATFORMS.indexOf(platform) === -1) {
        res.status(422).json({ error: "bad_platform" });
        return;
      }

      const p = checkPostedAt(body.postedAt);
      if (p.error) { res.status(422).json({ error: p.error }); return; }

      // The file is optional. A key is only accepted in the shape this
      // server issues, so a creator cannot point a row at someone else's
      // object by sending an arbitrary string.
      let fileKey = null, fileBytes = null, fileType = null;
      if (body.fileKey) {
        const okKey = new RegExp("^videos/" + code.replace(/[^A-Za-z0-9_-]/g, "") +
                                 "/\\d{4}-\\d{2}-\\d{2}-[a-f0-9]{24}\\.[a-z0-9]{1,5}$");
        if (!okKey.test(String(body.fileKey))) {
          res.status(422).json({ error: "bad_file_key" });
          return;
        }
        fileKey = String(body.fileKey);
        fileBytes = parseInt(body.fileBytes, 10) || null;
        fileType = typeof body.fileType === "string" && /^video\//i.test(body.fileType)
          ? body.fileType.slice(0, 60) : null;
      }

      const terms = await termsFor(code);
      const closes = new Date(p.postedAt.getTime() + terms.viewWindow * 86400000);
      const ends   = new Date(closes.getTime() + terms.reviewDays * 86400000);

      let row;
      try {
        const made = await sb("creator_videos", {
          method: "POST",
          headers: {
            apikey: SERVICE_KEY,
            Authorization: "Bearer " + SERVICE_KEY,
            Accept: "application/json",
            "Content-Type": "application/json",
            Prefer: "return=representation"
          },
          body: JSON.stringify(Object.assign({
            code:             code,
            video_url:        u.url,
            platform:         platform,
            posted_at:        p.postedAt.toISOString(),
            view_window_days: terms.viewWindow,
            review_days:      terms.reviewDays,
            window_closes_at: closes.toISOString(),
            review_ends_at:   ends.toISOString()
          }, fileKey ? {
            // Only sent when there IS a file, so a link-only submission
            // keeps working on a database where the file columns have
            // not been added yet.
            video_file_key:   fileKey,
            video_file_bytes: fileBytes,
            video_file_type:  fileType
          } : null))
        });
        row = made && made[0];
      } catch (e) {
        // 23505 on creator_videos_url_idx: this creator already submitted
        // this exact link. Paying it twice is the thing to prevent.
        if (e.status === 409 || (e.body || "").indexOf("23505") !== -1) {
          res.status(409).json({ error: "already_submitted" });
          return;
        }
        throw e;
      }

      res.status(200).json({ ok: true, video: shape(row) });
      return;
    }

    /* ── refresh ────────────────────────────────────────
       Captures AT MOST ONE due video for this creator, then falls through
       to the list. On the Vercel free plan cron runs once a day, so this
       is what keeps a count timely.

       It is bounded in a way that "fetch everything on open" is not: a row
       qualifies only while its window has closed and `views` is still
       null, and capturing it clears that. The work therefore shrinks to
       nothing, reloading a dashboard whose videos are all counted makes
       no outbound call at all. */

    if (body.action === "refresh" && process.env.MONID_API_KEY) {
      const due = await sb(
        "creator_videos?select=id,platform,video_url,capture_attempts" +
        "&code=eq." + encodeURIComponent(code) +
        "&views=is.null" +
        "&window_closes_at=lte." + encodeURIComponent(new Date().toISOString()) +
        "&capture_attempts=lt.4&order=review_ends_at.asc&limit=1"
      );
      const row = due && due[0];
      if (row) {
        const monid = require("./_lib/monid.js");
        const got = await monid.capture(row.platform, row.video_url, { timeoutMs: 12000 });
        const attempts = (row.capture_attempts || 0) + 1;
        const now = new Date().toISOString();

        if (got.ok) {
          const thumb = await require("./_lib/r2.js")
            .storeImage(code, row.id, got.thumbnailUrl);
          await sb("creator_videos?id=eq." + encodeURIComponent(row.id), {
            method: "PATCH",
            headers: {
              apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY,
              "Content-Type": "application/json", Prefer: "return=minimal"
            },
            body: JSON.stringify({
              views: got.views, views_source: "monid", views_recorded_at: now,
              platform_posted_at: got.postedAt, thumbnail_url: got.thumbnailUrl,
              thumbnail_key: thumb ? thumb.key : null,
              capture_attempts: attempts, capture_last_at: now, capture_error: null
            })
          });
        } else if (got.reason !== "rate_limited") {
          // Rate limiting is not this row's fault, so it does not spend an
          // attempt. Everything else does; a settled failure parks it.
          const dead = got.reason === "not_found" || got.reason === "unsupported" ||
                       got.reason === "bad_url";
          await sb("creator_videos?id=eq." + encodeURIComponent(row.id), {
            method: "PATCH",
            headers: {
              apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY,
              "Content-Type": "application/json", Prefer: "return=minimal"
            },
            body: JSON.stringify({
              capture_attempts: dead ? 4 : attempts,
              capture_last_at: now,
              capture_error: got.reason + (got.detail ? ": " + got.detail : "")
            })
          });
        }
      }
    }

    /* ── list (the default) ─────────────────────────────── */

    const rows = await sb(
      "creator_videos?select=" + encodeURIComponent(FIELDS) +
      "&code=eq." + encodeURIComponent(code) +
      "&order=posted_at.desc&limit=" + MAX_PER_CREATOR
    );

    // The terms go out whether or not there are videos yet: the tutorial
    // quotes the window length to a creator who has submitted nothing.
    const t = await termsFor(code);
    const r2lib = require("./_lib/r2.js");
    res.status(200).json({
      videos: (rows || []).map(function (r) {
        const v = shape(r);
        // Signed fresh on every load and good for 15 minutes. Nothing
        // long-lived is stored or handed out.
        v.thumbnail_url = r.thumbnail_key ? r2lib.viewUrl(r.thumbnail_key, 900) : null;
        return v;
      }),
      rate_per_1k: t.ratePer1k,
      pay_model: t.payModel,
      view_window_days: t.viewWindow,
      review_days: t.reviewDays
    });
  } catch (e) {
    // Opaque on purpose: upstream detail belongs in the Vercel log.
    res.status(502).json({ error: "upstream" });
  }
};

/* ── Response shape ───────────────────────────────────────
   `views` stays null when it has not been recorded. The page must show
   that as "not counted yet", never as 0. */

function shape(r) {
  if (!r) return null;
  return {
    id:               r.id,
    video_url:        r.video_url,
    platform:         r.platform,
    posted_at:        r.posted_at,
    window_closes_at: r.window_closes_at,
    review_ends_at:   r.review_ends_at,
    counts_for_quota: r.counts_for_quota,
    view_window_days: r.view_window_days,
    review_days:      r.review_days,
    has_file:         !!r.video_file_key,
    views:            r.views === null || r.views === undefined ? null : Number(r.views),
    status:           r.status,
    reject_reason:    r.reject_reason || null,
    earnings_usd:     n(r.earnings_usd),
    decided_at:       r.decided_at
  };
}

module.exports.shape = shape;
module.exports.checkUrl = checkUrl;
module.exports.checkPostedAt = checkPostedAt;
