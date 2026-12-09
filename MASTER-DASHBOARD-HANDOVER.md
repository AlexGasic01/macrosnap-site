# MacroSnap creator program → master dashboard

Everything a session building the **master dashboard** needs to know about
the creator program: what exists, where the data lives, what is still
missing, and the handful of things that will bite.

The creator-facing half is **built and live**. The admin half is not, and
that is what you are building.

Repo: `AlexGasic01/macrosnap-site` (**public** — no keys, codes or personal
email addresses ever go in it). Hosting: Vercel, static files plus
`/api/*` Node functions, no build step, no `package.json`.
Database: Supabase `glugytojrxzrlvcaxsnb`.

Deeper detail lives in `CREATOR-VIDEOS.md`, `CREATOR-AGREEMENT.md`,
`AGREEMENT-FOR-DASHBOARD.md` and `CREATOR-DASHBOARD.md` in that repo.

---

## 1. The one thing that costs money if you ignore it

The Creator Agreement, clause 4.2:

> If Company does not give that notice by the end of the Review Period,
> the video is treated as accepted.

**An unactioned video accepts itself and earns.** Nothing in software
enforces this; it is a contractual fact that the database does not know
about. So this query is the most important screen in the whole dashboard:

```sql
select id, code, video_url, views, review_ends_at,
       now() - review_ends_at as overdue_by
  from public.creator_videos
 where status = 'pending' and review_ends_at < now()
 order by review_ends_at;
```

Every row it returns **is already accepted**, whatever `status` says.
Build this as an alert, not a tab. The honest reconciliation is to set
them `accepted` and pay, not to decide late and pretend.

With the current terms (1-day counting window, 2-day review) the operator
has **three days from posting** to act on each video.

---

## 2. What exists today

| Surface | URL | State |
|---|---|---|
| Creator stats dashboard | `macrosnap.shop/creator/#t=<token>` | live |
| Creator video rail + submission | same page | live |
| Agreement signing | `macrosnap.shop/creators/agreement` | live |
| **Admin / operator UI** | — | **does not exist. This is your job.** |

A creator opens their dashboard with a secret token in the URL fragment,
sees their referral stats and their videos, pastes a link to each new
video (optionally attaching the file), and watches the view count and
decision arrive.

Recording view counts, accepting and rejecting are all **SQL by hand**
right now. The queries are in `supabase/creator_videos.sql`.

---

## 3. The four Supabase tables

All four are **RLS on, no policies, no grants**. Only the service role can
read or write them. The anon key sees nothing. This is deliberate and is
why every read goes through a Vercel function.

### `referral` — per-code stats (written by the iOS app)

Creator-safe columns: `code`, `name`, `active`, `commission_pct`,
`code_inputs`, `purchases`, `conversion_pct`, `net_revenue_usd`,
`commission_usd`, `last_input_at`, `last_purchase_at`, `created_at`.

**Never expose to a creator**: `note`, `sandbox_purchases`, the gross
`revenue_usd`, or any other creator's row. Treat the database as
production and run only selects unless the owner asks for a change.

### `creator_tokens` — dashboard links

`token` → `code`, plus `revoked_at`. A revoked token must 404 exactly like
an unknown one, so a caller learns nothing either way.

### `creator_agreements` — access record and signature

One row per creator, created when you add them, signature columns null
until they sign. Key columns: `access_code` (PK, **a password — never
render or log it**), `first_name`, `last_name`, `terms` (jsonb),
`referral_code`, `signed_at`, `agreement_sha256`, `signature_png_base64`,
`pdf_base64`, `ip_address`, `user_agent`.

`referral_code` is what joins this table to `referral.code`. Set it when
adding a creator or the system falls back to engine defaults.

### `creator_payouts` — one row per payment made

`code`, `amount_usd` (CHECK > 0), `method`, `reference`, `note`
(internal, never shown to a creator), `paid_at`.

**Insert a row when the money has actually left**, not when the request
arrives. The creator's available balance drops the moment you do.

Available balance = affiliate commission + accepted video earnings −
payouts, floored at zero. `/api/creator-stats` computes it and returns
`lifetime_usd`, `available_usd`, `paid_out_usd` and `video_usd`. Pending
and rejected videos count for nothing: pending is undecided, and clause
4.2 says a rejected video does not earn.

Recording a payout is the one write the master dashboard owes a creator
promptly. Until it exists, a creator's balance never goes down.


### `creator_videos` — one row per submitted video

| Column | Notes |
|---|---|
| `id` uuid | PK |
| `code` text | joins `referral.code` |
| `video_url`, `platform` | platform is `tiktok` \| `reels` \| `shorts` |
| `posted_at` | what the creator typed |
| `submitted_at` | when they submitted |
| `counts_for_quota` bool | clause 3.9, one platform only |
| `view_window_days`, `review_days` | **frozen at submission** from their terms |
| `window_closes_at`, `review_ends_at` | computed once, stored, never recomputed |
| `views` int | **NULL means not looked up yet. Never 0.** |
| `views_source` | `manual` \| `monid` |
| `views_recorded_at` | |
| `capture_attempts`, `capture_last_at`, `capture_error` | automatic capture bookkeeping |
| `platform_posted_at` | what the PLATFORM says, vs what the creator typed |
| `thumbnail_url`, `thumbnail_key` | url expires in hours; the key is the copy in R2 |
| `video_file_key/_bytes/_type` | the optional upload, in R2 |
| `status` | `pending` \| `accepted` \| `rejected` |
| `reject_reason` | **required** when rejected, enforced by a CHECK |
| `decided_at`, `earnings_usd` | frozen at decision |

Two unique indexes matter: `(code, video_url)` stops the same link being
paid twice, and `creator_agreements(referral_code)` keeps the join 1:1.

---

## 4. What the master dashboard has to build

### 4.1 Three work queues

```sql
-- needs a view count (only when automatic capture did not get it)
select * from public.creator_videos
 where views is null and window_closes_at <= now()
   and capture_attempts >= 4;

-- needs a decision
select * from public.creator_videos
 where views is not null and status = 'pending';

-- OVERDUE: already accepted, see §1
select * from public.creator_videos
 where status = 'pending' and review_ends_at < now();
```

### 4.2 Recording a count by hand

```sql
update public.creator_videos
   set views = $1, views_source = 'manual', views_recorded_at = now()
 where id = $2;
```

### 4.3 Accepting and rejecting

Accepting computes earnings from the creator's rate. Rejecting **must**
give a reason (a CHECK enforces it) and earns nothing.

```sql
update public.creator_videos v
   set status = 'accepted', decided_at = now(),
       earnings_usd = round((v.views / 1000.0) *
         coalesce((a.terms->>'ratePer1k')::numeric, 0), 2)
  from public.creator_agreements a
 where v.id = $1 and a.referral_code = v.code;

update public.creator_videos
   set status = 'rejected', decided_at = now(), earnings_usd = 0,
       reject_reason = $2
 where id = $1;
```

The creator **sees `reject_reason`**. Clause 4.2 requires the reason to be
given, so write something a person can act on, not a code.

### 4.4 Serving a stored file or thumbnail

Objects live in Cloudflare R2. `api/_lib/r2.js` in the site repo is a
dependency-free SigV4 signer (verified against `@smithy/signature-v4`).
Reuse it rather than writing another: `presignGet` for a short-lived view
URL, `viewUrl(key, seconds)` for the convenience wrapper.

Never hand a creator a URL to another creator's object. Keys are
namespaced `videos/<code>/…` and `thumbs/<code>/…`.

### 4.5 Adding a creator

Currently a manual SQL insert (template in
`supabase/creator_agreements.sql`). An admin form for this is the obvious
first thing to build. It needs to write `access_code`, `first_name`,
`last_name`, `terms` and `referral_code` together — and must also create
the matching `referral` row and `creator_tokens` entry, or the creator has
an agreement and no dashboard.

---

## 5. Rules for the admin side

**Never put the service role key in a browser.** It bypasses every
permission check in the database. It belongs in a server environment and
is read only by server code. This rule already killed one version of the
creator dashboard.

**Give the admin view its own endpoint and its own auth.** Do not extend
`/api/creator-stats`, `/api/creator-videos` or the agreement endpoints
with an "admin" flag. They are scoped to one creator by a token, and
widening them is one bug away from letting a creator read or write
everyone's rows. A separate endpoint with a separate secret is the cheaper
thing to get right.

**A creator may never write `views`, `status`, `reject_reason` or
`earnings_usd`.** The creator-facing endpoint does not accept those fields
at all. Keep it that way.

**Never render or return `access_code`.** It is the credential for signing
the agreement. Key admin rows on name or id.

**`ip_address`, `user_agent`, `agreement_sha256` are evidence.** Fine in an
internal view, wrong in anything a creator sees.

---

## 6. Traps that have already caused bugs here

**`views` NULL is not 0.** A count that has not been looked up must never
render as "0" — a creator reads that as "nobody watched it". The exact
mistake (`Number(null) === 0`) shipped once on commission rates and paid
0% instead of falling back. Test for absence before coercing.

**PostgREST serialises `numeric` as a STRING.** `earnings_usd` arrives as
`"12.48"`, not `12.48`. Same for `commission_pct` and `net_revenue_usd`.

**A signed agreement is immutable.** `pdf_base64` and `agreement_sha256`
are the record. Editing `terms` afterwards changes only what a freshly
rendered agreement would say. Never show a figure recomputed from `terms`
as "what they signed". An admin UI that edits `terms` on a signed row
should warn or refuse.

**Decided videos must use the frozen `earnings_usd`,** never a
recomputation. If a rate changes later, a recomputation would silently
rewrite what a creator was told they earned.

**Vercel bakes env vars at build time.** A variable added after the last
build does not exist until a redeploy. The symptom is a 500 with
`not_configured` naming the missing variable.

**Deadlines are stored, not derived.** `window_closes_at` and
`review_ends_at` are computed once at submission. Do not recompute them
from `terms` — editing a creator's terms must not move a deadline that
has already passed.

---

## 7. Automatic view capture (already built)

`api/capture-views.js`, run by Vercel Cron at 03:17 daily (Hobby allows
one cron a day), plus an opportunistic sweep when a creator opens their
dashboard that captures **at most one** due video.

It calls **Monid**, a gateway to data endpoints, using only two hard-coded
**$0/call** endpoints so it cannot spend money however it is called:

| Platform | Endpoint | Price |
|---|---|---|
| TikTok | `sft//free/tiktok/video` | $0 |
| YouTube Shorts | `sft//free/youtube/video` | $0 |
| Instagram Reels | — | no free per-URL endpoint; **manual** |

Free tier is **50/hour and 200/day per workspace, shared across all
platforms** — not per creator. One call per video for its whole life sits
far inside that. Anything per-page-view would not.

It writes `views` and **never a status**. Accepting and rejecting stay a
human act with a reason, which is what clause 4.2 requires.

A 404 from the platform means the video is gone or private. That is
evidence for clause 3.3(e), **not** an automatic rejection. The row is
parked at the attempt cap with `capture_error = 'not_found'` and waits
for a person.

---

## 8. Environment

| Variable | Used by |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | everything |
| `MONID_API_KEY` | view capture |
| `CRON_SECRET` | the capture job's auth gate |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | file and thumbnail storage |
| `R2_MAX_FILE_BYTES` | optional, default 200 MB |
| `CAPTURE_BATCH`, `CAPTURE_BUDGET_MS`, `CAPTURE_MAX_ATTEMPTS` | optional, 5 / 40000 / 4 |
| `RESEND_API_KEY`, `AGREEMENT_EMAIL_FROM`, `AGREEMENT_EMAIL_TO` | agreement email |

---

## 9. The agreement, in one paragraph

`lib/agreement-engine.js` is a dependency-free module that turns a
creator's `terms` jsonb into the agreement text, HTML and PDF. It runs in
a browser (`window.MS`) or Node (`globalThis.MS`). Anything absent from
`terms` falls back to `MS.DEFAULTS` — currently `viewWindow: 1`,
`reviewDays: 2`. The capture endpoint `require`s it so those numbers have
one source of truth.

If you render a PDF: **do not swap in stock Inter**. `pdf-lib`'s subsetter
drops composite glyphs and the wordmark renders as "acr nap". Use the
decomposed fonts at `assets/agreement/Inter-{Regular,Bold}.ttf`.

Clauses worth knowing: **3.4** link submitted within 24h of posting (the
API enforces it), **3.3(e)** video must stay live, **3.9** only one
platform earns per video, **4.2** accept/reject with a reason inside the
Review Period or it is deemed accepted, **4.4** rate lock then 7 days'
notice, **4.5** 30 days to dispute a figure.

---

## 10. Known gaps

- **No admin UI at all.** Everything in §4 is SQL today.
- **No way to resend or recover a creator's dashboard link or access code.**
- **Re-signing destroys the first signature's evidence.** No amendment flow.
- **Nothing enforces the rate lock in software.** A `jsonb_set` will
  happily change a locked creator's rate.
- **No notice workflow** for clause 4.4's 7 days' written notice.
- **Rate limiting on the creator endpoints is in-memory per serverless
  instance**, so it slows a guessing attack rather than stopping it.
- **Instagram Reels view counts are manual.** No free per-URL endpoint.
- **TikTok thumbnails may be HEIC**, which Chrome will not render. The
  card hides a backdrop it cannot decode. If TikTok backdrops never
  appear, that is why, and the fix is transcoding on the way into R2.
