-- ═══════════════════════════════════════════════════════════
-- creator_payouts — one row per payment made to a creator
--
-- Full context: MASTER-DASHBOARD-HANDOVER.md at the repo root.
--
-- Without this table there is no such thing as an available balance:
-- earnings only ever accumulate and a creator's dashboard shows the same
-- figure forever, however much has actually been paid.
--
-- Same access model as the rest: RLS on, no policies, no grants, so only
-- the service role can read or write it.
-- ═══════════════════════════════════════════════════════════

create table if not exists public.creator_payouts (
  id          uuid primary key default gen_random_uuid(),

  -- joins to public.referral.code
  code        text not null,

  amount_usd  numeric(10,2) not null,
  method      text,                   -- 'paypal' | 'bank' | ...
  reference   text,                   -- your transfer reference
  note        text,                   -- internal only, never shown to a creator
  paid_at     timestamptz not null default now(),
  created_at  timestamptz not null default now(),

  -- A payout is money leaving. Zero or negative would quietly inflate a
  -- creator's available balance, so it is refused outright.
  constraint creator_payouts_amount_ck check (amount_usd > 0)
);

alter table public.creator_payouts enable row level security;
revoke all on public.creator_payouts from anon, authenticated;

create index if not exists creator_payouts_code_idx
  on public.creator_payouts (code, paid_at desc);


-- ═══════════════════════════════════════════════════════════
-- Operating it
-- ═══════════════════════════════════════════════════════════

-- ── Record a payment ───────────────────────────────────────
-- Do this when the money has actually left, not when the request arrives.
-- The creator's available balance drops by this amount immediately.

-- insert into public.creator_payouts (code, amount_usd, method, reference)
-- values ('BANGA', 60.00, 'paypal', 'txn_abc123');


-- ── What a creator is owed right now ───────────────────────
-- Lifetime earnings are affiliate commission plus every ACCEPTED video's
-- frozen earnings. Pending and rejected videos earn nothing: pending is
-- not yet decided, and clause 4.2 says a rejected video does not earn.

-- select r.code,
--        coalesce(r.commission_usd, 0)                  as affiliate_usd,
--        coalesce(v.video_usd, 0)                       as video_usd,
--        coalesce(r.commission_usd, 0) + coalesce(v.video_usd, 0)
--                                                       as lifetime_usd,
--        coalesce(p.paid_usd, 0)                        as paid_usd,
--        greatest(0, coalesce(r.commission_usd, 0) + coalesce(v.video_usd, 0)
--                    - coalesce(p.paid_usd, 0))         as available_usd
--   from public.referral r
--   left join (select code, sum(earnings_usd) as video_usd
--                from public.creator_videos
--               where status = 'accepted'
--               group by code) v on v.code = r.code
--   left join (select code, sum(amount_usd) as paid_usd
--                from public.creator_payouts
--               group by code) p on p.code = r.code
--  order by available_usd desc;


-- ── Who is over their minimum payout ───────────────────────
-- terms.minPayout is per creator (clause 5.1). This is the list of people
-- who could legitimately ask to be paid.

-- select r.code, a.terms->>'minPayout' as min_payout,
--        greatest(0, coalesce(r.commission_usd, 0)
--                    + coalesce(v.video_usd, 0)
--                    - coalesce(p.paid_usd, 0)) as available_usd
--   from public.referral r
--   left join public.creator_agreements a on a.referral_code = r.code
--   left join (select code, sum(earnings_usd) as video_usd
--                from public.creator_videos where status = 'accepted'
--               group by code) v on v.code = r.code
--   left join (select code, sum(amount_usd) as paid_usd
--                from public.creator_payouts group by code) p on p.code = r.code
--  where greatest(0, coalesce(r.commission_usd, 0) + coalesce(v.video_usd, 0)
--                    - coalesce(p.paid_usd, 0))
--        >= coalesce((a.terms->>'minPayout')::numeric, 0);


-- ── A creator's payment history ────────────────────────────
-- Excludes `note`, which is internal.

-- select paid_at, amount_usd, method, reference
--   from public.creator_payouts
--  where code = 'BANGA'
--  order by paid_at desc;
