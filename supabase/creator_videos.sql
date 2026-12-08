-- ═══════════════════════════════════════════════════════════
-- creator_videos — one row per submitted video
--
-- Full context: CREATOR-VIDEOS.md at the repo root.
--
-- The creator submits a LINK (clause 3.4). MacroSnap looks the view count
-- up by hand and records it here, then accepts or rejects (clause 4.2).
--
-- Same access model as public.referral and public.creator_agreements: RLS
-- on, no policies, no grants, so only the service role can read or write.
-- ═══════════════════════════════════════════════════════════

create table if not exists public.creator_videos (
  id                uuid primary key default gen_random_uuid(),

  -- joins to public.referral.code
  code              text not null,

  -- what was submitted
  video_url         text not null,
  platform          text not null,          -- tiktok | reels | shorts
  posted_at         timestamptz not null,   -- when the CREATOR posted it
  submitted_at      timestamptz not null default now(),
  counts_for_quota  boolean not null default true,   -- clause 3.9

  -- The contractual clock, frozen at submission from the creator's own
  -- terms. Stored rather than derived so that editing a creator's terms
  -- later cannot silently move a deadline that has already passed.
  view_window_days  integer not null,
  review_days       integer not null,
  window_closes_at  timestamptz not null,   -- posted_at + view_window_days
  review_ends_at    timestamptz not null,   -- window_closes_at + review_days

  -- The number. NULL means NOT LOOKED UP YET, never zero.
  views             integer,
  views_source      text,                   -- 'manual' | 'monid'
  views_recorded_at timestamptz,

  -- Automatic capture (api/capture-views.js). Attempts are counted so a
  -- permanently broken row stops being retried instead of burning the
  -- shared free-tier allowance every tick, forever.
  capture_attempts  integer not null default 0,
  capture_last_at   timestamptz,
  capture_error     text,

  -- What the PLATFORM says, as opposed to what the creator typed. A wide
  -- gap between this and posted_at means the submission misstated when it
  -- went up, which is what clause 3.4 is about.
  platform_posted_at timestamptz,
  thumbnail_url      text,

  -- The optional copy of the file, in Cloudflare R2. The link is what the
  -- agreement asks for (clause 3.4); the file is so a video the creator
  -- later deletes can still be reposted under the licence in clause 6.2.
  video_file_key     text,
  video_file_bytes   bigint,
  video_file_type    text,

  -- The platform's own thumbnail, copied into R2. The URL the platform
  -- hands back is signed and dies within hours, so only the bytes are
  -- worth keeping. Shown as the backdrop of the card.
  thumbnail_key      text,

  -- The decision (clause 4.2)
  status            text not null default 'pending',   -- pending|accepted|rejected
  reject_reason     text,
  decided_at        timestamptz,
  earnings_usd      numeric(10,2),

  created_at        timestamptz not null default now(),

  constraint creator_videos_status_ck
    check (status in ('pending', 'accepted', 'rejected')),
  constraint creator_videos_platform_ck
    check (platform in ('tiktok', 'reels', 'shorts')),
  constraint creator_videos_views_ck
    check (views is null or views >= 0),
  -- A rejection must say why: clause 4.2 requires the reason to be given.
  constraint creator_videos_reject_reason_ck
    check (status <> 'rejected' or coalesce(btrim(reject_reason), '') <> '')
);

-- ── Already created this table? ───────────────────────────
-- The file columns were added later. `create table if not exists` will
-- NOT alter an existing table, so run this once:
--
--   alter table public.creator_videos
--     add column if not exists video_file_key   text,
--     add column if not exists video_file_bytes bigint,
--     add column if not exists video_file_type  text,
--     add column if not exists thumbnail_key    text;
--
-- Symptom if you skip it: submitting a video with a file attached fails
-- with a PostgREST error naming video_file_key.


alter table public.creator_videos enable row level security;
revoke all on public.creator_videos from anon, authenticated;

create index if not exists creator_videos_code_idx
  on public.creator_videos (code, posted_at desc);

-- Drives the work queues in §4 below.
create index if not exists creator_videos_queue_idx
  on public.creator_videos (status, review_ends_at);

-- Drives the capture job's "what is due" query.
create index if not exists creator_videos_due_idx
  on public.creator_videos (window_closes_at, review_ends_at)
  where views is null;

-- The same video must never be submitted twice: it would be paid twice.
create unique index if not exists creator_videos_url_idx
  on public.creator_videos (code, video_url);


-- ── Link a creator's agreement to their referral code ──────
-- Needed so a video's earnings can be worked out from the rate in
-- creator_agreements.terms. The two tables had no shared key.

alter table public.creator_agreements
  add column if not exists referral_code text;

create unique index if not exists creator_agreements_referral_code_idx
  on public.creator_agreements (referral_code)
  where referral_code is not null;

-- Set it for each creator you have already added, e.g.
--   update public.creator_agreements set referral_code = 'BANGA'
--    where access_code = '<code>';
--
-- Without it, a submitted video falls back to the engine defaults
-- (1-day window, 2-day review) instead of that creator's own terms.


-- ═══════════════════════════════════════════════════════════
-- Operating it
-- ═══════════════════════════════════════════════════════════

-- ── 1. Videos waiting for a view count ─────────────────────
-- The window has closed, so the number is final and can be looked up.

-- select v.code, v.platform, v.video_url, v.posted_at, v.window_closes_at,
--        v.review_ends_at
--   from public.creator_videos v
--  where v.views is null
--    and v.window_closes_at <= now()
--  order by v.review_ends_at;


-- ── 2. Record a view count ─────────────────────────────────

-- update public.creator_videos
--    set views = 12480,
--        views_source = 'manual',
--        views_recorded_at = now()
--  where id = '<uuid>';


-- ── 3. Accept or reject (clause 4.2) ───────────────────────
-- Accepting computes the earnings from the creator's rate. Rejecting MUST
-- give a reason, and earns nothing.

-- update public.creator_videos v
--    set status = 'accepted',
--        decided_at = now(),
--        earnings_usd = round(
--          (v.views / 1000.0) *
--          coalesce((a.terms->>'ratePer1k')::numeric, 0), 2)
--   from public.creator_agreements a
--  where v.id = '<uuid>'
--    and a.referral_code = v.code;

-- update public.creator_videos
--    set status = 'rejected', decided_at = now(), earnings_usd = 0,
--        reject_reason = 'Not kept live for the required time (clause 3.3(e))'
--  where id = '<uuid>';


-- ── 4. OVERDUE — these are already accepted ────────────────
-- Clause 4.2: "If Company does not give that notice by the end of the
-- Review Period, the video is treated as accepted." These rows have passed
-- that deadline undecided, so they ARE accepted whatever this table says.
-- Watch this query; it is the one that costs money.

-- select id, code, video_url, views, review_ends_at,
--        now() - review_ends_at as overdue_by
--   from public.creator_videos
--  where status = 'pending'
--    and review_ends_at < now()
--  order by review_ends_at;

-- Bringing the data back in line with the contract:
--
--   update public.creator_videos v
--      set status = 'accepted', decided_at = now(),
--          earnings_usd = round((coalesce(v.views, 0) / 1000.0) *
--            coalesce((a.terms->>'ratePer1k')::numeric, 0), 2)
--     from public.creator_agreements a
--    where v.status = 'pending' and v.review_ends_at < now()
--      and a.referral_code = v.code;
--
-- Note this pays 0 for a row whose views were never recorded. Record the
-- count first, then run it.
