# Manage Subscription pages

**Manage Subscription** in the top bar goes to `/login`. After logging in:

- **No active subscription** (RevenueCat says so) goes to the paywall, `/subscription/paywall`.
- **Active subscription, or status unknown** goes to the account page, `/subscription`.

"Unknown" covers two cases: RevenueCat isn't connected, or RevenueCat can't be
reached. It goes to the account page so that a paying customer is never shown
the paywall. **So nobody sees the paywall until `REVENUECAT_SECRET_KEY` is set**
(see below).

Both pages send logged-out visitors to `/login`. A subscriber who opens the
paywall is sent to `/subscription`. The shared code is in `subscription/auth.js`.

## What works now

- **Log in.** Only email and password accounts can log in, through Supabase's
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
`https://pay.rev.cat/povivxyxuwbbeucj/`.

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
  `/subscription/`, so set that as the success URL in the link settings. The
  person is still logged in there.
- With `REVENUECAT_SECRET_KEY` set, `/subscription/` shows the new plan.

**In RevenueCat:**
- Both web products must be attached to the same entitlement the app checks.
- Yearly has a 3-day free trial, to match the badge on the paywall.
- The prices must match `PLANS`: $4.99 a month and $30 a year.

To go back to sending people to the App Store, set `WEB_PURCHASES = false`.

Apple and Google rules about linking to web purchases from inside the app are
separate. This page just has to exist on the website.
