/* ═══════════════════════════════════════════════════════════
   Monid — view counts for a posted video, by its URL.

   Monid is a gateway to many data endpoints. This module deliberately
   exposes only THREE of them, hard-coded below. It never calls
   /v1/discover and never picks an endpoint at runtime, so a bug or a bad
   row cannot send money somewhere unintended: the worst case is a call to
   one of the three endpoints here, at the price listed here.
   ═══════════════════════════════════════════════════════════ */

const API = "https://api.monid.ai/v1";

/* platform -> the one endpoint allowed for it.

   FREE TIER ONLY. Every endpoint here is $0/call, so this module cannot
   spend money however it is called. Paid alternatives exist for all three
   platforms and are deliberately not listed.

   Instagram has no free per-URL endpoint — sft's free Instagram tools take
   an account handle and return recent reels, which cannot answer "how many
   views does THIS post have". So reels is absent, and a reels row falls
   through to "unsupported": the job parks it and the count is entered by
   hand, exactly as before.

   The free tier is 50/hour and 200/day PER WORKSPACE, shared across every
   platform — not per creator. One call per video for its whole life keeps
   that comfortable; anything per-page-view would not. */
const ENDPOINTS = {
  tiktok: {
    provider: "sft", endpoint: "/free/tiktok/video",
    body: function (url) { return { video: url }; },
    price: 0
  },
  shorts: {
    provider: "sft", endpoint: "/free/youtube/video",
    body: function (url) { return { video: url }; },
    price: 0
  }
};

/* Views live under different names depending on the provider. Checked in
   order; the first present, numeric, non-negative value wins.

   A missing count is NOT zero. It returns null, so the caller can leave
   the row unrecorded and try again rather than writing a 0 that would
   read to the creator as "nobody watched this". */
const VIEW_KEYS = ["views", "viewCount", "view_count", "playCount", "play_count", "plays"];

function pickViews(out) {
  if (!out || typeof out !== "object") return null;
  const src = out.data && typeof out.data === "object" ? out.data : out;
  for (let i = 0; i < VIEW_KEYS.length; i++) {
    const v = src[VIEW_KEYS[i]];
    if (typeof v === "number" && isFinite(v) && v >= 0) return Math.floor(v);
    if (typeof v === "string" && /^\d+$/.test(v)) return parseInt(v, 10);
  }
  return null;
}

function pickPostedAt(out) {
  const src = (out && out.data) || out || {};
  const raw = src.postedAt || src.published_at || src.publishedAt || src.createTime;
  if (!raw) return null;
  const t = Date.parse(raw);
  return isNaN(t) ? null : new Date(t).toISOString();
}

function pickThumb(out) {
  const src = (out && out.data) || out || {};
  const u = src.thumbnailUrl || src.thumbnail_url || src.cover || null;
  return typeof u === "string" && /^https:\/\//i.test(u) ? u : null;
}

/* ── One capture ──────────────────────────────────────────
   Resolves to one of:
     { ok: true,  views, postedAt, thumbnailUrl, cost }
     { ok: false, reason: "not_found" }        video deleted or private
     { ok: false, reason: "rate_limited" }     stop the batch
     { ok: false, reason: "no_views" }         ran, but no count in output
     { ok: false, reason: "unsupported" | "bad_url" | "error", detail }
   It never throws. */

async function capture(platform, url, opts) {
  const o = opts || {};
  const key = o.apiKey || process.env.MONID_API_KEY;
  if (!key) return { ok: false, reason: "not_configured" };

  const spec = ENDPOINTS[platform];
  if (!spec) return { ok: false, reason: "unsupported" };
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) {
    return { ok: false, reason: "bad_url" };
  }

  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, o.timeoutMs || 25000);

  try {
    const r = await fetch(API + "/run", {
      method: "POST",
      signal: ctl.signal,
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Monid-Client": "macrosnap-capture"
      },
      body: JSON.stringify({
        provider: spec.provider,
        endpoint: spec.endpoint,
        input: spec.body(url)
      })
    });

    // 429 means the shared free-tier allowance is spent. The caller stops
    // the whole batch: hammering it would only burn the next window too.
    if (r.status === 429) return { ok: false, reason: "rate_limited" };

    const data = await r.json().catch(function () { return null; });

    // A failed lookup still answers with a complete run object, and the
    // gateway mirrors the provider's status onto its own response — so a
    // dead video arrives as HTTP 404 carrying a usable body. Read the body
    // before trusting r.ok, or every gone video looks like a transport
    // error and gets retried until the attempt cap.
    const looksLikeRun = data && typeof data === "object" &&
      (data.providerResponse || data.status || data.runId);
    if (!looksLikeRun) {
      return { ok: false, reason: "error", detail: "http " + r.status };
    }

    // A run can come back still RUNNING. Poll until the budget is spent.
    let run = data;
    const deadline = Date.now() + (o.pollMs || 20000);
    while (run.status === "RUNNING" || run.status === "PENDING") {
      if (Date.now() > deadline) return { ok: false, reason: "timeout" };
      await new Promise(function (res) { setTimeout(res, 2000); });
      const pr = await fetch(API + "/runs/" + encodeURIComponent(run.runId), {
        signal: ctl.signal,
        headers: { Authorization: "Bearer " + key, Accept: "application/json" }
      });
      if (pr.status === 429) return { ok: false, reason: "rate_limited" };
      run = await pr.json().catch(function () { return { status: "FAILED" }; });
    }

    const http = run.providerResponse && run.providerResponse.httpStatus;

    // The video is gone or private. That is evidence for clause 3.3(e),
    // but it is NOT an automatic rejection: clause 4.2 makes that a
    // decision someone takes and gives a reason for.
    if (http === 404) return { ok: false, reason: "not_found" };

    if (run.status !== "COMPLETED") {
      return { ok: false, reason: "error", detail: String(run.status || "unknown") };
    }

    const views = pickViews(run.output);
    const cost = (run.price && run.price.amount && Number(run.price.amount.value)) || 0;

    if (views === null) return { ok: false, reason: "no_views", cost: cost };

    return {
      ok: true,
      views: views,
      postedAt: pickPostedAt(run.output),
      thumbnailUrl: pickThumb(run.output),
      cost: cost,
      expectedPrice: spec.price,
      runId: run.runId
    };
  } catch (e) {
    return { ok: false, reason: e.name === "AbortError" ? "timeout" : "error",
             detail: String(e && e.message || e).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { capture: capture, ENDPOINTS: ENDPOINTS, pickViews: pickViews };
