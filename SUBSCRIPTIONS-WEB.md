# Manage Subscription pages

**Manage Subscription** in the top bar opens **Create account**,
`/login/?mode=signup`. The links under the form switch to **Log in** or
**Reset Password**.

1. The person signs up or logs in with email and password.
   - New accounts, and logins to accounts that were never confirmed, enter the
     6-digit code from the "Confirm sign up" email.
   - Anyone already logged in during that tab skips straight on.
2. Then (`afterAuth` in `subscription/auth.js`):
   - **Active subscription** → `/subscription`, the account page.
   - **No active subscription** → `/subscription/paywall`.
   - **Status unknown** (RevenueCat unreachable) → the account page.
3. On the paywall, **Start My Transformation** goes straight to RevenueCat
   checkout for the picked plan. While `WEB_PURCHASES = false`, it opens the App
   Store instead.

Both pages send logged-out visitors to sign-up. A subscriber who opens the
paywall is sent to `/subscription`.

Accounts made on the website can only be used in the app once the app's email
login is released.

## What works now

- **Log in / Create account.** Only email and password accounts are supported, through Supabase's
  `POST /auth/v1/token?grant_type=password` with the public anon key.
  - People who signed in with Apple or Google are sent to their App Store or
    Google Play settings.
  - The session lives in `sessionStorage`. It survives a reload and ends when the
    tab closes.
- **Account card.** It shows the email and a Log out button.
- **Subscription card.** It calls `POST /api/subscription-status`.
  - Until `REVENUECAT_SECRET_KEY` is set, the endpoint answers `unknown`. The page
    then shows "manage it where you bought it" with App Store and Google Play
    links.
- **Paywall.** It copies the app's paywall: Monthly $4.99/mo and Yearly
  $2.50/mo ($30 a year, 3 DAYS FREE badge).
  - The prices are display text in `PLANS` in `subscription/auth.js`. Keep them
    in step with RevenueCat.
  - **Start My Transformation** opens RevenueCat checkout (see below).

## Showing real subscription status

1. In RevenueCat, go to Project settings > API keys and copy a **secret** key
   (`sk_...`).
2. Add it in Vercel > Settings > Environment Variables as `REVENUECAT_SECRET_KEY`,
   then redeploy.
3. `api/subscription-status.js` looks people up by their **Supabase user id**.
   That works only if the app calls `Purchases.logIn(<supabase user id>)`. If the
   app uses a different RevenueCat App User ID, change `appUserId` in that file.

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are already set for the creator
pages, and the endpoints use them to check who is logged in.

## Web purchasing (RevenueCat Web Billing)

> **Currently OFF** (`WEB_PURCHASES = false`). Start My Transformation opens the
> App Store for now. Turn it on only after the app calls
> `Purchases.logIn(<supabase user id>)` and that update has shipped. Add
> `REVENUECAT_SECRET_KEY` at the same time, not before: until the app logs
> people in, every subscriber is stored under an anonymous id, so the website
> would see paying customers as unsubscribed and show them the paywall.

Web purchasing goes through RevenueCat Web Billing, paid through Stripe, using a
**Web Purchase Link**: `PURCHASE_LINK` in `subscription/auth.js`. It is
`https://pay.rev.cat/povivxyxuwbbeucj/`, the **live** link. The sandbox (test) link is `https://pay.rev.cat/sandbox/klhbgzsawbzvnpxu/`.

**Start My Transformation** sends the person to:

    PURCHASE_LINK + <supabase user id> + ?package_id=<plan id>

- The user id is how the purchase lands on the same RevenueCat customer the app
  uses, which unlocks Pro in the app. **That only works if the app calls
  `Purchases.logIn(<supabase user id>)`.**
- The plan ids in `PLANS` are `$rc_monthly` and `$rc_annual`, RevenueCat's
  default package identifiers. If your offering uses other identifiers, change
  them in `PLANS`.
- If RevenueCat ignores `package_id`, people simply choose the plan again on the
  checkout page.
- The checkout opens in the same tab. After paying, RevenueCat redirects to
  `/subscription/welcome/`, so set
  `https://www.macrosnap.shop/subscription/welcome/` as the success URL in the
  link settings. That page shows the steps to start using the app: download,
  open, Sign In, enter details. The Google Play button shows "Currently in
  progress".
- With `REVENUECAT_SECRET_KEY` set, `/subscription/` shows the new plan.

**Yearly free trial, only for people who've never bought anything.** This
matches the yearly product's RevenueCat setting "Trial & intro eligibility:
Has never made any purchase". RevenueCat enforces that rule at checkout.
`/api/subscription-status` returns `trial_eligible: false` if the person's
RevenueCat record has any purchase (any product, any store, trial or paid,
expired or not). For them, the paywall:
- shows a **SAVE 50%** badge on yearly in place of "3 DAYS FREE"
- sends checkout to `YEARLY_NO_TRIAL_PACKAGE` in `subscription/auth.js`, the
  package for the yearly product without a trial. It must be in the same
  offering as `PURCHASE_LINK`.

RevenueCat refuses the trial at checkout either way, so editing the link
doesn't get around it. App Store purchases made under anonymous ids only
count once the app calls `Purchases.logIn`.

**In RevenueCat:**
- Both web products must be attached to the same entitlement the app checks.
- Yearly has a 3-day free trial, to match the badge on the paywall.
- The prices must match `PLANS`: $4.99 a month and $30 a year.

To go back to sending people to the App Store, set `WEB_PURCHASES = false`.

Apple and Google rules about linking to web purchases from inside the app are
separate. This page just has to exist on the website.
