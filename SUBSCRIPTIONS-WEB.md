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
    in step with what the app and checkout actually charge.
  - While `WEB_PURCHASES = false`, **Start My Transformation** opens the App
    Store. When it's on, the button starts a web checkout for the selected plan.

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

## Turning on web purchasing

Pick one way to take payment:

- **RevenueCat Web Billing (recommended).** Purchases land in RevenueCat next to
  the app's, so the app unlocks Pro with no extra work.
- **Stripe Checkout through RevenueCat's Stripe integration.** Make sure each
  purchase carries the Supabase user id, so RevenueCat ties it to the right
  account.

Then:

1. In `api/subscription-checkout.js`, replace the `TODO` with code that creates a
   checkout session for `plan` and returns `{ url }`.
   - Pass `user.id` along as the customer or app user id.
   - Keep any secret key in a Vercel environment variable, never in the page.
2. In `subscription/auth.js`:
   - Check `PLANS`. Each plan's `id` is what the endpoint receives, and its
     `price`, `per`, `billed` and `badge` are what the paywall shows.
   - Set `WEB_PURCHASES = true`.
3. Set the checkout's success and cancel URLs to
   `https://www.macrosnap.shop/subscription`. After paying, the person lands back
   there and the status card shows the new plan.
4. Test with Stripe test mode or a RevenueCat sandbox before going live.

Apple and Google rules about linking to web purchases from inside the app are
separate. This page just has to exist on the website.
