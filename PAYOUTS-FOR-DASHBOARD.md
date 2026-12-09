# Recording payouts → master dashboard

How to build the payout screen: what to write, what to check before
writing it, and the cases that will catch you out.

Companion to `MASTER-DASHBOARD-HANDOVER.md`. The table is
`supabase/creator_payouts.sql` in `AlexGasic01/macrosnap-site`.

---

## 1. The one rule

**Insert a payout row when the money has actually left**, not when the
request arrives and not when you approve it.

The creator's available balance drops the instant you insert. Record it
early and their dashboard says they have been paid when they have not;
forget to record it and they can ask again for money you already sent,
with a dashboard agreeing with them.

Nothing else in the system writes to this table.

---

## 2. The table

```sql
create table public.creator_payouts (
  id          uuid primary key default gen_random_uuid(),
  code        text not null,          -- joins referral.code
  amount_usd  numeric(10,2) not null, -- CHECK (amount_usd > 0)
  method      text,                   -- 'paypal' | 'bank' | ...
  reference   text,                   -- your transfer reference
  note        text,                   -- INTERNAL. Never shown to a creator.
  paid_at     timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
```

RLS on, no policies, no grants: service role only, like every other table
here. `note` is not returned by any creator-facing endpoint and must not
be.

### Writing one

```sql
insert into public.creator_payouts (code, amount_usd, method, reference, paid_at)
values ($1, $2, $3, $4, $5)
returning id, paid_at;
```

`paid_at` defaults to `now()`. Pass it explicitly when back-dating a
transfer that went out earlier, which is the normal case if you are
catching up on records.

---

## 3. The balance, and keeping it the same everywhere

```
lifetime  = referral.commission_usd
          + sum(creator_videos.earnings_usd where status = 'accepted')

available = lifetime - sum(creator_payouts.amount_usd)
```

`/api/creator-stats` already computes this and returns `lifetime_usd`,
`available_usd`, `paid_out_usd` and `video_usd`. **Compute it the same way
or the two dashboards will disagree about money**, which is the worst kind
of bug to have with a creator reading one of them.

Pending and rejected videos count for nothing. Pending is undecided, and
clause 4.2 says a rejected video does not earn.

```sql
select r.code,
       coalesce(r.commission_usd, 0)                     as affiliate_usd,
       coalesce(v.video_usd, 0)                          as video_usd,
       coalesce(r.commission_usd,0) + coalesce(v.video_usd,0)
                                                         as lifetime_usd,
       coalesce(p.paid_usd, 0)                           as paid_usd,
       coalesce(r.commission_usd,0) + coalesce(v.video_usd,0)
         - coalesce(p.paid_usd, 0)                       as available_usd
  from public.referral r
  left join (select code, sum(earnings_usd) as video_usd
               from public.creator_videos where status = 'accepted'
              group by code) v on v.code = r.code
  left join (select code, sum(amount_usd) as paid_usd
               from public.creator_payouts group by code) p on p.code = r.code
 order by available_usd desc;
```

### One deliberate difference from the creator's view

The creator's dashboard **floors `available_usd` at zero**: an
overpayment is not a debt to put in front of someone.

**Your query above must NOT floor it.** A negative figure means you have
paid out more than the creator has earned, and you need to see that. It
happens legitimately: see clawback in §5.

---

## 4. Check before you pay

Four things, three of them contractual. None are enforced in software, so
the dashboard is where they live.

| Check | Clause | Rule |
|---|---|---|
| Over the minimum | 5.1 | `available >= terms.minPayout` |
| Within the weekly cap | 5.2 | payouts this Payout Week + this one `<= terms.weeklyCap` |
| Not more than the balance | — | `amount <= available` |
| Payment details on file | 5.1(c) | identity and tax details where needed |

A **Payout Week is Monday 00:00 to Sunday 23:59 UTC**, defined in clause 1.

```sql
-- what has already gone out this Payout Week
select coalesce(sum(amount_usd), 0) as paid_this_week
  from public.creator_payouts
 where code = $1
   and paid_at >= date_trunc('week', (now() at time zone 'utc'));
```

`date_trunc('week', …)` is Monday-based in Postgres, which matches the
agreement. Keep it in UTC; a local timezone will move the boundary and
quietly let a cap be exceeded.

**The cap limits payouts, not earnings.** Clause 5.2 is explicit that
anything above it stays in the balance for a later week, so never reduce
a creator's balance to fit the cap. Pay the cap, leave the rest.

### Who is eligible right now

```sql
select r.code, a.terms->>'minPayout' as min_payout,
       a.terms->>'weeklyCap'  as weekly_cap,
       a.terms->>'payoutMethod' as method,
       coalesce(r.commission_usd,0) + coalesce(v.video_usd,0)
         - coalesce(p.paid_usd,0) as available_usd
  from public.referral r
  left join public.creator_agreements a on a.referral_code = r.code
  left join (select code, sum(earnings_usd) as video_usd
               from public.creator_videos where status = 'accepted'
              group by code) v on v.code = r.code
  left join (select code, sum(amount_usd) as paid_usd
               from public.creator_payouts group by code) p on p.code = r.code
 where coalesce(r.commission_usd,0) + coalesce(v.video_usd,0)
         - coalesce(p.paid_usd,0)
       >= coalesce((a.terms->>'minPayout')::numeric, 0)
 order by available_usd desc;
```

`minPayout`, `weeklyCap` and `payoutMethod` are per creator, in
`creator_agreements.terms`, reachable through `referral_code`. If that
column is not set the join gives null and you silently lose every check,
so treat a null `min_payout` as a data problem, not as zero.

---

## 5. Clawback, which this table cannot express

Clause 5.5 lets you reclaim payment for a video that was removed,
breached clause 7, or earned its views through manipulation.

**`amount_usd` has a CHECK of `> 0`, so you cannot record a negative
payout** — and you should not want to. A negative row would *raise* the
available balance, since available subtracts payouts. It would do the
opposite of a clawback.

Reverse the earning instead, which is what clause 5.5 actually describes:

```sql
update public.creator_videos
   set status = 'rejected', decided_at = now(), earnings_usd = 0,
       reject_reason = 'Removed before the end of the required period (clause 3.3(e))'
 where id = $1;
```

That drops `lifetime` by the video's earnings, and `available` with it.

**If they had already been paid for it, available goes negative.** That is
correct and is exactly why your query must not floor. The creator's own
dashboard will show zero, and clause 5.5 gives you two routes: deduct it
from their next payout, or ask them to repay within 14 days of written
notice. Deducting is just paying them less than available next time; the
arithmetic handles itself once the negative is there.

If you ever need an adjustment that is not tied to a specific video, that
needs a new table with signed amounts. Do not repurpose this one.

---

## 6. The screen

Per creator:

- **Available balance** (unfloored) and **lifetime earnings**
- **Paid this Payout Week** against their `weeklyCap`
- **Their minimum payout**, with the balance flagged when under it
- **Payment history**: `paid_at`, `amount_usd`, `method`, `reference`
- A **record payout** form: amount prefilled to `min(available, cap
  remaining)`, method prefilled from `terms.payoutMethod`, a reference
  field, and `paid_at` editable for back-dating

Prefill the amount, but let it be overridden. A partial payment is
normal, and the balance handles it with no special case.

### A creator's history

Never return `note`.

```sql
select paid_at, amount_usd, method, reference
  from public.creator_payouts
 where code = $1
 order by paid_at desc;
```

---

## 7. Things that will bite

**PostgREST returns `numeric` as a STRING.** `amount_usd` arrives as
`"60.00"`. Summing without `Number()` concatenates.

**Round money once, at the end.** The site rounds to 2dp after summing,
not per row.

**Never recompute a video's earnings.** `creator_videos.earnings_usd` is
frozen at the decision. If a creator's `ratePer1k` changes later, a
recomputation would rewrite what they were already told they earned.

**No idempotency key.** Submitting the form twice inserts two payouts and
halves the balance twice. Disable the button on submit and check for a
payout with the same `code`, `amount_usd` and `reference` in the last few
minutes before inserting.

**Deleting a payout row is a real edit to someone's balance.** Prefer not
to. If a payment genuinely failed and was never sent, delete it and say so
in an internal note somewhere; do not record a compensating entry, because
there is no sign to make it with.

**`code` has no foreign key** to `referral`. A typo inserts a payout
against a creator that does not exist and it will never surface. Pick the
code from a list, never free text.
