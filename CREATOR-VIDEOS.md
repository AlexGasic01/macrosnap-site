# Creator videos — manual view tracking

Design for per-video tracking on the creator dashboard, where **view counts
are entered by hand** by MacroSnap rather than pulled from a platform API.

**The creator side is built and deployed.** Link submission, the video rail
and the read-only view all work. What is NOT built is the admin side: view
counts and accept/reject are SQL for now (§9), and the master dashboard is
where that UI belongs.

Companion docs: `CREATOR-DASHBOARD.md` (the stats dashboard),
`AGREEMENT-FOR-DASHBOARD.md` (the agreement system), `CREATOR-AGREEMENT.md`.

---

## 1. Why manual

The three platforms differ sharply:

| Platform | Automated view counts |
|---|---|
| YouTube Shorts | Public. API key only, no creator consent needed. |
| Instagram Reels | Needs a Business/Creator account + the creator authorising an app. |
| TikTok | Needs Login Kit, app review, and the creator granting `video.list`. Only ever returns the authorising user's own videos — a public URL cannot be read. |

Scraping is out: it breaches all three platforms' terms and the number is
the basis for paying real money, so it has to be defensible under the
dispute process in clause 4.5.

So: **MacroSnap looks the number up and records it.** Automation can be
added per-platform later without changing the schema — an automated capture
just writes the same columns with a different `views_source`.

---

## 2. Who does what

| | |
|---|---|
| **Master dashboard** | Where MacroSnap enters view counts and accepts/rejects. The admin surface lives here, not on macrosnap.shop. |
| **macrosnap.shop `/creator`** | **Read-only.** Shows the creator what was recorded. Never writes. |
| **Supabase** | The shared table below. Service-role only, as everything else is. |

This split matters: `AGREEMENT-FOR-DASHBOARD.md` §6 already says the admin
view needs its own endpoint and its own auth, and must never reuse a
creator-scoped one. A creator-facing endpoint that can write view counts is
one bug away from a creator writing their own.

---

## 3. The table

The migration is `supabase/creator_videos.sql`, with the operational
queries in it. Abbreviated here:

```sql
create table if not exists public.creator_videos (
  id                uuid primary key default gen_random_uuid(),

  -- who. `code` joins to referral.code; see §6 on the join problem.
  code              text not null,

  -- the video
  platform          text not null,          -- 'tiktok' | 'reels' | 'shorts'
  video_url         text not null,
  posted_at         timestamptz not null,   -- creator submits within 24h (clause 3.4)
  counts_for_quota  boolean not null default true,  -- clause 3.9: one platform only

  -- the contractual clock, computed when the row is created from the
  -- creator's own terms. Stored, not derived, so changing a creator's
  -- terms later cannot silently move a deadline that already passed.
  window_closes_at  timestamptz not null,   -- posted_at + terms.viewWindow
  review_ends_at    timestamptz not null,   -- window_closes_at + terms.reviewDays

  -- the number, entered by hand
  views             integer,                -- NULL = not recorded yet. NOT zero.
  views_source      text,                   -- 'manual' now; 'youtube_api' etc. later
  views_recorded_at timestamptz,
  views_recorded_by text,

  -- the decision (clause 4.2)
  status            text not null default 'pending',
                    -- pending | in_review | accepted | rejected
  reject_reason     text,                   -- required when rejected
  decided_at        timestamptz,

  earnings_usd      numeric(10,2),          -- frozen at decision time

  created_at        timestamptz not null default now()
);

alter table public.creator_videos enable row level security;
revoke all on public.creator_videos from anon, authenticated;

create index on public.creator_videos (code, posted_at desc);
create index on public.creator_videos (status, review_ends_at);
```

Same access model as `referral` and `creator_agreements`: RLS on, **no
policies**, no grants. Only the service role reads or writes it.

---

## 4. Two traps worth naming

**`views` NULL is not `views` 0.** A video whose count has not been looked
up yet must not render as "0 views" — the creator will read that as "nobody
watched it". Test for absence before coercing:

```js
const recorded = row.views !== null && row.views !== undefined;
```

This exact mistake (`Number(null) === 0`) already shipped once in this
project, on commission rates, and paid 0% instead of falling back. Don't
repeat it.

**`numeric` comes back from PostgREST as a string.** `earnings_usd` will
arrive as `"12.48"`, not `12.48`.

---

## 5. Deemed acceptance is an operational obligation

Clause 4.2, as it now stands:

> If Company does not give that notice by the end of the Review Period, the
> video is treated as accepted.

So an unactioned video **accepts itself and earns**. With `viewWindow: 1`
and `reviewDays: 2`, that is three days from posting.

The master dashboard therefore needs a work queue, not just a table:

| Queue | Condition |
|---|---|
| Needs a view count | `window_closes_at <= now()` and `views is null` |
| Needs a decision | `views is not null` and `status = 'in_review'` |
| **Overdue — already accepted** | `review_ends_at < now()` and `status in ('pending','in_review')` |

The third row is the one that costs money. Treat it as an alert, and when
reconciling, remember those videos are contractually accepted whatever the
table says — the honest fix is to set them `accepted`, not to decide late.

A nightly job that flips overdue rows to `accepted` would keep the data
honest to the contract. Worth building alongside.

---

## 6. The join problem, now unavoidable

Earnings are `views / 1000 × terms.ratePer1k`, and `ratePer1k` lives in
`creator_agreements.terms`. But `creator_agreements` has **no foreign key to
`referral.code`** — the names are stored separately in each and the legal
name rarely matches the handle.

`AGREEMENT-FOR-DASHBOARD.md` §5 listed this as a future problem. Per-video
earnings make it a present one. The fix is the one named there:

```sql
alter table public.creator_agreements add column referral_code text;
create unique index on public.creator_agreements (referral_code)
  where referral_code is not null;
```

Set it when adding a creator. Then `creator_videos.code` →
`creator_agreements.referral_code` → `terms` is a clean path to the rate.

---

## 7. What the creator sees

The rail mocked up at the link below: portrait phone frames, newest on the
left, an info card centred in each showing views, earnings and status.

- `views is null` → "Counting views" / "Awaiting review", never a number.
- `status = 'rejected'` → show `reject_reason`. Clause 4.2 requires the
  reason to be given, so withholding it in the UI puts you in breach.
- Never expose another creator's rows, `views_recorded_by`, or anything
  from `private.referral_signups`.

Upload: clause 3.4 requires the creator to submit **the link** within 24
hours of posting, so link submission — not file upload — is the contractual
flow and much the cheaper build. File upload can come later if wanted.

---

## 8. What is built, and what is not

| | |
|---|---|
| `supabase/creator_videos.sql` | the table, the `referral_code` link, and the queues as commented queries |
| `POST /api/creator-videos` | `action: "list"` and `action: "submit"`, token-authed exactly as `creator-stats` is |
| `/creator` page | the rail, the submit form, all four states |
| **Admin entry** | **not built** — run the SQL in the migration, or build it into the master dashboard |
| **File upload** | **not built** — see below |

### The endpoint

`{ token, action: "submit", url, platform, postedAt }` →
`422 bad_url` / `bad_platform` / `bad_posted_at` / `posted_in_future` /
`too_late`, `409 already_submitted`, `404 not_found`, `500 not_configured`,
`502 upstream`.

A creator can submit a link and read their own rows. They cannot write
`views`, `status`, `reject_reason` or `earnings_usd` — those are not
accepted from the browser at all.

Clause 3.4 is enforced in code: a `postedAt` more than 24 hours old is
rejected with `too_late`. Without that, submitting late would *extend* the
counting window rather than forfeit it.

The window and review lengths come from the creator's own `terms` when
`referral_code` is set, and otherwise from `MS.DEFAULTS` in
`lib/agreement-engine.js` — which the endpoint `require`s, so there is one
source of truth for those numbers.

### File upload: Cloudflare R2

The link is what clause 3.4 asks for. The file is optional, and exists so
that a video the creator later deletes can still be reposted under the
licence in clause 6.2.

R2 over Supabase Storage: 10 GB free against 1 GB, and no egress charge
against a 5 GB monthly cap. Video is what burns a free tier, so the egress
line is the one that matters.

`api/_lib/r2.js` signs the upload. It is AWS Signature V4 by hand with
`node:crypto`, so the repo stays on Vercel's zero-config path with no
`package.json`. The browser PUTs **straight to R2**: a Vercel function body
caps out around 4.5 MB, so a video cannot pass through the server.

Three things the signature binds, so a URL cannot be reused for something
else: the key, the content type, and the **exact** byte count.

Env: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
optionally `R2_MAX_FILE_BYTES` (200 MB). With any of them missing, the
upload endpoint answers `503 uploads_unavailable` and link-only submission
carries on working.

The key is `videos/<code>/<date>-<random>.<ext>`. The creator's own filename
never reaches it, and a submitted key is checked against that exact shape
for that creator's code, so nobody can point their row at another
creator's object.

**Verified against the official AWS SDK**, not against a doc example:
`@smithy/signature-v4` and this module produce identical signatures for a
basic PUT, a large file, a key with spaces and brackets, and a GET.


## 9. Automatic capture (free tier only)

`api/capture-views.js`, run by Vercel Cron, reads videos whose counting
window has closed and whose `views` is null, fetches the count from Monid
by the submitted URL, and writes it. It writes `views` and never a status.

`api/_lib/monid.js` hard-codes the endpoints. **Both are $0/call**, so the
job cannot spend money however it is called:

| Platform | Endpoint | Price |
|---|---|---|
| TikTok | `sft//free/tiktok/video` | $0 |
| YouTube Shorts | `sft//free/youtube/video` | $0 |
| Instagram Reels | — | no free per-URL endpoint; entered by hand |

Instagram's free sft tools take an account handle and return recent reels,
which cannot answer "how many views does THIS post have". Paid per-URL
endpoints exist (~$0.002/call) and are deliberately not wired in. A reels
row returns `unsupported`, is parked, and waits for a manual count.

The free tier is **50/hour and 200/day per workspace, shared across every
platform** — not per creator. One call per video for its whole life sits
far inside that. Anything per-page-view would not: a creator with 20
videos would spend the hourly allowance for everyone in two refreshes.

Env: `MONID_API_KEY`, `CRON_SECRET`, plus the Supabase pair. Tunable:
`CAPTURE_BATCH` (5), `CAPTURE_BUDGET_MS` (40000), `CAPTURE_MAX_ATTEMPTS` (4).

**Vercel Hobby allows one cron per day**, so `vercel.json` asks for 03:17
daily and the dashboard does the rest.

### The dashboard sweep

A daily cron can leave a count a day late, so `/api/creator-videos` takes
`action: "refresh"`: it captures **at most one** video of that creator's
whose window has closed and whose count is still missing, then returns the
list as usual.

This is bounded in a way that fetching everything on open is not. A row
qualifies only while uncounted, and capturing it removes it from that set,
so the work shrinks to nothing: a dashboard with nothing outstanding makes
no outbound call at all. The page also checks before asking — it only
sweeps when a painted card is actually due — and the sweep runs after the
list, so the rail never waits on it.


## 10. Not decided

- Whether MacroSnap or the creator picks the platform under clause 3.9.
- Whether rejected videos show their view count or hide it.
- Whether earnings are shown while a video is still in review.
