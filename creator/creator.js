/* ═══════════════════════════════════════════════════════════
   MacroSnap, creator dashboard

   Talks to /api/creator-stats, never to Supabase. public.referral is
   readable only by the service role, which lives on the server and must
   never reach a browser.

   The dashboard link carries a TOKEN, not a code: codes are public (creators
   post them), so a code in the URL would let anyone open anyone's numbers.
   The token is exchanged for a row server-side.
   ═══════════════════════════════════════════════════════════ */

(function () {
  "use strict";

  /* ── Configuration ────────────────────────────────────── */

  var ENDPOINT = "/api/creator-stats";

  var SHARE_URL =
    "https://apps.apple.com/us/app/macrosnap-ai-calorie-tracker/id6759880124";

  var STORE_KEY = "ms-creator-token";

  /* ── Elements ─────────────────────────────────────────── */

  var views = {
    loading:  document.getElementById("crLoading"),
    dash:     document.getElementById("crDash"),
    payouts:  document.getElementById("crPayouts"),
    error:    document.getElementById("crError")
  };

  var shareBtn  = document.getElementById("crShare");
  var shareNote = document.getElementById("crShareNote");
  var payoutBtn = document.getElementById("crPayout");
  var signOut   = document.getElementById("crSignOut");

  var currentCode = "";

  function show(name) {
    Object.keys(views).forEach(function (k) {
      if (views[k]) views[k].hidden = k !== name;
    });
  }

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  function fail(title, body) {
    setText("crErrorTitle", title);
    setText("crErrorBody", body);
    show("error");
  }

  /* ── The token ────────────────────────────────────────────
     From the fragment, which browsers never put in a Referer header or a
     server log, so the secret survives being tapped through to the App
     Store. Both /creator/#t=<token> and /creator/#<token> work. */

  function tokenFromHash() {
    var raw = window.location.hash.replace(/^#/, "");
    if (!raw) return "";
    var viaParam = new URLSearchParams(raw).get("t");
    var token = viaParam || raw;
    return /^[a-f0-9]{32,128}$/i.test(token) ? token : "";
  }

  // The fragment carries the token AND which view to show, so a payout
  // link can be shared and the back button works, without the token ever
  // reaching a server log.
  function viewFromHash() {
    var raw = window.location.hash.replace(/^#/, "");
    return new URLSearchParams(raw).get("view") === "payouts" ? "payouts" : "dash";
  }

  function remembered() {
    try { return localStorage.getItem(STORE_KEY) || ""; } catch (e) { return ""; }
  }
  function remember(token) {
    try { localStorage.setItem(STORE_KEY, token); } catch (e) {}   // private mode
  }
  function forget() {
    try { localStorage.removeItem(STORE_KEY); } catch (e) {}
  }

  /* ── Fetch ────────────────────────────────────────────── */

  function loadStats(token) {
    return fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ token: token })
    }).then(function (r) {
      if (r.status === 404) return null;                 // unknown or revoked
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }

  /* ── Formatting ───────────────────────────────────────── */

  function num(v) {
    return v === null || v === undefined ? "0" : Number(v).toLocaleString();
  }

  function pct(v) {
    return v === null || v === undefined ? "N/A" : Number(v).toFixed(1) + "%";
  }

  // First value that is actually present. Not `a || b`: 0 is a real
  // balance and must not fall through to the older field.
  function pick(a, b) {
    return a === null || a === undefined ? b : a;
  }

  function money(v) {
    if (v === null || v === undefined) return "N/A";
    return "$" + Number(v).toLocaleString(undefined, {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }

  // Trailing .0 reads like false precision on a rate set by hand: 20 shows
  // as "20%", 17.5 keeps its half.
  // A per-view rate reads better without the trailing cents when it is a
  // whole number: "$1/1000 views", not "$1.00/1000 views".
  function trimCents(v) {
    var n = Math.round(Number(v) * 100) / 100;
    return n % 1 === 0 ? String(n) : n.toFixed(2);
  }

  function perView(v) {
    if (typeof v !== "number" || !isFinite(v)) return "N/A";
    return "$" + trimCents(v) + "/1000 views";
  }

  function rate(v) {
    if (v === null || v === undefined) return "N/A";
    return String(Math.round(Number(v) * 10) / 10) + "%";
  }

  // "today" / "yesterday" / "3 days ago" / a date once it stops being recent.
  function when(iso) {
    if (!iso) return "never";
    var then = new Date(iso);
    if (isNaN(then.getTime())) return "never";

    var days = Math.floor((Date.now() - then.getTime()) / 86400000);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 30) return days + " days ago";
    return then.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  /* ── Paint ────────────────────────────────────────────── */

  // Payouts are monthly and automatic (agreement clause 5.1): the
  // month's cleared earnings go out at the end of that month. The date is
  // the creator's own last day of this month, written "December 31st".
  function setPayoutInfo() {
    var now = new Date();
    var last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    var d = last.getDate();
    var suffix = d === 31 ? "st" : "th";   // a month ends on the 28th to 31st
    setText("crNextPayout", last.toLocaleDateString("en-US", { month: "long" }) + " " + d + suffix);
    if (payoutBtn) payoutBtn.href = hashFor("payouts");
  }

  function paint(row) {
    currentCode = row.code;

    setText("crName", row.name || "there");
    setText("crCode", row.code);

    setText("crPurchasesInline", num(row.purchases));
    setText("crPurchasesWord",
            Number(row.purchases) === 1 ? "purchase" : "purchases");

    setText("crUses", num(row.code_inputs));
    setText("crPurchases", num(row.purchases));
    setText("crConversion", pct(row.conversion_pct));
    setText("crRevenue", money(row.net_revenue_usd));
    setupRate(row);
    // Lifetime is affiliate commission plus accepted video earnings, so a
    // creator paid per view sees their money. It used to read
    // commission_usd alone, which was $0.00 for them however much they
    // had made. Both fall back to the old field if an older deploy of the
    // endpoint is still answering.
    setText("crEarned", money(pick(row.lifetime_usd, row.commission_usd)));
    setupAvailable(row);

    // The "last used / last purchase" line is off the page for now.
    // setText no-ops on a missing id, so these stand ready for its return.
    setText("crLastInput", when(row.last_input_at));
    setText("crLastPurchase", when(row.last_purchase_at));

    // A switched-off code still shows its history, and the numbers it
    // already earned are unaffected, but the creator needs to know it stopped
    // taking new signups, or they'll post it and wonder.
    var paused = document.getElementById("crPaused");
    if (paused) paused.hidden = row.active !== false;

    setPayoutInfo();
    show("dash");
  }

  /* ── Available balance, split by where it came from ──────
     A payout is one amount and does not say which earnings it settled,
     so the only split that needs no extra data is pro rata to the two
     lifetime streams. The remainder goes to the second share, which
     keeps the two adding back to the total however the rounding lands.
     This is a breakdown of ONE balance, not two separate pots, and the
     popup says so. */

  // Short labels so the tile keeps one line and the grid does not reflow
  // when the choice changes. The spoken label is the long form, and the
  // hint under the figure says which balance a split belongs to.
  var AVAIL_VIEWS = [
    { key: "total",      label: "Available balance", say: "Available balance" },
    { key: "commission", label: "From commission",   say: "Available from commission" },
    { key: "views",      label: "From views",        say: "Available from views" }
  ];
  var availAt = 0, availRow = null;

  function availIndex(key) {
    for (var i = 0; i < AVAIL_VIEWS.length; i++) {
      if (AVAIL_VIEWS[i].key === key) return i;
    }
    return 0;
  }

  function splitAvailable(row) {
    var available = Number(pick(row.available_usd, row.commission_usd)) || 0;
    var fromCommission = Number(row.commission_usd) || 0;
    var fromVideos = Number(row.video_usd) || 0;
    var lifetime = fromCommission + fromVideos;

    if (lifetime <= 0 || available <= 0) {
      return { total: available, commission: 0, views: 0 };
    }
    var c = Math.round(available * (fromCommission / lifetime) * 100) / 100;
    return {
      total: available,
      commission: c,
      views: Math.round((available - c) * 100) / 100
    };
  }

  function paintAvailable() {
    if (!availRow) return;
    var parts = splitAvailable(availRow);
    var view = AVAIL_VIEWS[availAt];
    var value = view.key === "total" ? parts.total
              : view.key === "commission" ? parts.commission : parts.views;

    setText("crAvailable", money(value));
    setText("crAvailableLabel", view.label);

    var btn = document.getElementById("crAvailable");
    if (btn) {
      btn.setAttribute("aria-label",
        (view.say || view.label) + ": " + money(value) + ". Tap to choose a source.");
    }
    var menu = document.getElementById("crAvailableMenu");
    if (menu) {
      var items = menu.querySelectorAll(".stat-menu-item");
      for (var i = 0; i < items.length; i++) {
        items[i].setAttribute("aria-checked",
          items[i].getAttribute("data-avail") === view.key ? "true" : "false");
      }
    }
  }

  function setupAvailable(row) {
    availRow = row;
    availAt = 0;
    paintAvailable();
  }

  /* ── One picker, used by both tiles ──────────────────────
     A figure that opens a small menu. `attr` is the data attribute the
     menu items carry, and `onPick` is handed the chosen value. */
  function wirePicker(btnId, menuId, attr, onPick) {
    var btn = document.getElementById(btnId);
    var menu = document.getElementById(menuId);
    if (!btn || !menu) return;

    var tile = btn.closest ? btn.closest(".stat") : null;
    var grid = tile && tile.parentNode;

    function open(yes) {
      menu.hidden = !yes;
      btn.setAttribute("aria-expanded", yes ? "true" : "false");
      // Lift the tile and its grid while the menu is down, or the blocks
      // below the grid paint over it and swallow the clicks.
      if (tile) tile.classList.toggle("is-picking", yes);
      if (grid) grid.classList.toggle("is-picking", yes);
      if (yes) {
        var on = menu.querySelector('[aria-checked="true"]') ||
                 menu.querySelector(".stat-menu-item");
        if (on) on.focus();
      }
    }

    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      // A tile with only one option left is not a picker any more.
      if (btn.getAttribute("aria-haspopup") !== "menu") return;
      open(menu.hidden);
    });

    menu.addEventListener("click", function (e) {
      var item = e.target.closest ? e.target.closest(".stat-menu-item") : null;
      if (!item) return;
      e.stopPropagation();
      onPick(item.getAttribute(attr));
      open(false);
      btn.focus();
    });

    // Arrow keys walk the menu, the way a menu is expected to behave.
    menu.addEventListener("keydown", function (e) {
      var items = [].slice.call(menu.querySelectorAll(".stat-menu-item:not([hidden])"));
      var at = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        var next = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }
    });

    // Escape and a click anywhere else close it, like the stat popups.
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !menu.hidden) { open(false); btn.focus(); }
    });
    document.addEventListener("click", function (e) {
      if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) open(false);
    });
  }

  wirePicker("crAvailable", "crAvailableMenu", "data-avail", function (key) {
    availAt = availIndex(key);
    paintAvailable();
  });

  /* ── Rate tile: commission rate or view rate ─────────────
     Which one leads is the creator's own pay model, so a creator paid
     per view does not open their dashboard to "Commission rate 0%".
     Where only one rate applies the tile is a plain figure, because a
     menu of one is a menu that wastes a tap. */

  // ratePicked tells a creator's own choice apart from the default. The
  // stats call lands before the videos call, so the first paint runs with
  // no view rate yet and would otherwise settle on commission and stay
  // there once the real rate turned up.
  var rateShown = null, rateRow = null, ratePicked = false;

  // Both are always on the menu, the way the balance tile offers all
  // three. A rate the creator is not on reads "N/A", which is an answer.
  var RATE_VIEWS = ["view", "commission"];

  function defaultRate() {
    // The signed pay model decides, and the figures decide when the
    // agreement does not say. "hybrid" earns both ways, and the videos
    // are the part the creator acts on, so it leads on the view rate.
    var want = payModel === "affiliate" ? "commission"
             : (payModel === "view" || payModel === "hybrid") ? "view"
             : (hasRate() ? "view" : "commission");
    return want;
  }

  function paintRate() {
    if (!rateRow) return;
    if (!ratePicked) rateShown = defaultRate();
    var view = rateShown === "view";

    var btn = document.getElementById("crRate");
    if (btn) {
      btn.textContent = "";
      if (view && hasRate()) {
        // Two parts, not one string: "/1000 views" at full size is three
        // lines in a tile this wide. The unit rides alongside at label
        // size so the whole rate stays on one line.
        btn.appendChild(el("span", null, "$" + trimCents(ratePer1k)));
        btn.appendChild(el("span", "stat-unit", "/1000 views"));
      } else {
        btn.textContent = view ? "N/A" : rate(rateRow.commission_pct);
      }
      btn.setAttribute("aria-label",
        (view ? "View rate: " + perView(ratePer1k)
              : "Commission rate: " + rate(rateRow.commission_pct)) +
        ". Tap to see the other rate.");
    }
    setText("crRateLabel", view ? "View rate" : "Commission rate");

    var pop = document.getElementById("crRatePop");
    if (pop) {
      pop.textContent = view
        ? "What you're paid per 1,000 views on a video we accept."
        : "The % you make off every sale with your code.";
    }
    var menu = document.getElementById("crRateMenu");
    if (menu) {
      var items = menu.querySelectorAll(".stat-menu-item");
      for (var i = 0; i < items.length; i++) {
        items[i].setAttribute("aria-checked",
          items[i].getAttribute("data-rate") === rateShown ? "true" : "false");
      }
    }
  }

  function setupRate(row) {
    rateRow = row;
    rateShown = null;
    ratePicked = false;
    paintRate();
  }

  wirePicker("crRate", "crRateMenu", "data-rate", function (key) {
    rateShown = key;
    ratePicked = true;
    paintRate();
  });

  function paintPayouts(row) {
    var list = (row && row.payouts) || [];
    setText("crPaidTotal", money(pick(row.paid_out_usd, 0)));
    setText("crPaidAvailable", money(pick(row.available_usd, row.commission_usd)));
    setText("crPaidCount", String(list.length));

    var rail = document.getElementById("crPayoutRail");
    if (!rail) return;
    rail.textContent = "";

    // Nothing paid out yet just shows an empty rail: the tiles above
    // already say "0 payments", so a sentence saying it again adds nothing.
    if (!list.length) {
      rail.hidden = true;
      return;
    }
    rail.hidden = false;

    // The API sends newest first, which is the order they are shown in.
    // The number counts from the oldest, so the first payment ever sent
    // stays Payout 1 however many arrive after it.
    list.forEach(function (p, i) {
      rail.appendChild(payoutCard(p, list.length - i));
    });
  }

  function payoutCard(p, number) {
    var card = el("div", "pay-card");
    card.setAttribute("role", "listitem");

    card.appendChild(el("span", "pay-card-n", "Payout " + number));
    card.appendChild(el("span", "pay-card-amt", money(p.amount_usd)));

    var when = p.paid_at ? new Date(p.paid_at) : null;
    var ok = when && !isNaN(when.getTime());

    var stamp = el("span", "pay-card-when");
    stamp.appendChild(el("span", "pay-card-date",
      ok ? when.toLocaleDateString(undefined,
            { day: "numeric", month: "short", year: "numeric" })
         : "Date not recorded"));
    if (ok) {
      stamp.appendChild(el("span", "pay-card-time",
        when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })));
      // The full timestamp on hover, for when a payment is queried.
      stamp.title = when.toLocaleString();
    }
    card.appendChild(stamp);

    // Method and reference are what a creator matches against their bank,
    // so they stay on the card even though they read as fine print.
    card.appendChild(el("span", "pay-card-method" + (p.method ? " is-set" : ""),
      p.method ? String(p.method) : "Method not recorded"));
    if (p.reference) {
      var ref = el("span", "pay-card-ref", String(p.reference));
      ref.title = String(p.reference);
      card.appendChild(ref);
    }
    return card;
  }

  // Switching views must carry the token through. Writing a bare
  // "#view=payouts" drops it from the URL, and the page then depends
  // entirely on localStorage, which a private window does not keep: the
  // creator would be signed out by clicking a nav link and reloading.
  // Only ever preserves a token that is already in the fragment; it never
  // puts one there that was not.
  function hashFor(view) {
    var raw = window.location.hash.replace(/^#/, "");
    var params = new URLSearchParams(raw);
    var token = params.get("t");
    if (!token && /^[a-f0-9]{32,128}$/i.test(raw)) token = raw;   // the #<token> form
    var out = new URLSearchParams();
    if (token) out.set("t", token);
    out.set("view", view);
    return "#" + out.toString();
  }

  function showView(which) {
    var nav = document.getElementById("crNavView");
    var label = document.getElementById("crNavLabel");
    var payouts = which === "payouts";
    show(payouts ? "payouts" : "dash");
    if (nav) {
      nav.textContent = payouts ? "Dashboard" : "Payouts";
      nav.href = hashFor(payouts ? "dash" : "payouts");
      nav.hidden = false;
    }
    if (label) label.textContent = payouts ? "Payout history" : "Creator dashboard";
  }

  function go(token) {
    show("loading");
    loadStats(token).then(function (row) {
      if (!row) {
        forget();
        fail("This link isn't valid",
             "It may have been replaced or switched off. Ask us for a fresh dashboard link and we'll send one over.");
        return;
      }
      remember(token);
      currentToken = token;
      paint(row);
      paintPayouts(row);
      showView(viewFromHash());

      // The token stays in the fragment, so switching views must not
      // reload or the page would lose it.
      window.addEventListener("hashchange", function () {
        if (!views.dash || views.error.hidden === false) return;
        showView(viewFromHash());
      });
      // After paint, so the tutorial sits over a dashboard rather than a
      // blank page, and only ever on a creator's first visit. Not over the
      // payout history: it is about submitting videos, and a creator who
      // opened a payouts link did not come for that.
      if (!tourSeen() && viewFromHash() === "dash") openTour();
      // Separate call, deliberately: a videos outage must not take the
      // stats dashboard down with it.
      showSkeletons(3);
      loadVideos(token);
    })["catch"](function () {
      fail("Couldn't load your numbers",
           "Something went wrong at our end. Try again in a minute.");
    });
  }

  /* ── Wiring ───────────────────────────────────────────── */

  if (shareBtn) {
    shareBtn.addEventListener("click", function () {
      var message = "Use code " + currentCode + " at " + SHARE_URL;
      var done = function () { shareNote.textContent = "Copied."; };
      var nope = function () {
        shareNote.textContent = "Couldn't copy. Select it by hand: " + message;
      };

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(message).then(done)["catch"](nope);
      } else {
        nope();
      }
    });
  }

  /* ── Refresh ─────────────────────────────────────────────
     Both calls again, the same two the page boots with. Guarded against
     a second press while one is in flight, so a creator leaning on it
     cannot stack up requests. */
  (function wireRefresh() {
    var btn = document.getElementById("crRefresh");
    if (!btn) return;
    var busy = false;

    btn.addEventListener("click", function () {
      if (busy || !currentToken) return;
      busy = true;
      btn.classList.add("is-spinning");
      btn.disabled = true;

      // The cards leave before the skeletons arrive, running the entry
      // animation backwards, so a refresh reads as a replacement rather
      // than a flicker. The calls wait on it: a quarter of a second on a
      // button the creator pressed themselves is not a wait.
      fadeOutCards().then(function () {
        showSkeletons(3);
        // Neither call is allowed to take the other down, and the button
        // comes back whatever happened.
        var stats = loadStats(currentToken).then(function (row) {
          if (!row) return;
          paint(row);
          paintPayouts(row);
        })["catch"](function () {});
        var vids = loadVideos(currentToken)["catch"](function () {});
        return Promise.all([stats, vids]);
      }).then(function () {
        busy = false;
        btn.classList.remove("is-spinning");
        btn.disabled = false;
      });
    });
  })();

  /* Signing out drops the token and the only way back is the emailed
     link, so it asks first. Escape and the veil both mean "stay". */
  if (signOut) {
    var bye = document.getElementById("crBye");
    var byeGo = document.getElementById("crByeGo");
    var byeNo = document.getElementById("crByeCancel");
    var byeVeil = document.getElementById("crByeVeil");

    function askBye(open) {
      if (!bye) return;
      bye.hidden = !open;
      if (open && byeNo) byeNo.focus();
      else signOut.focus();
    }

    function doSignOut() {
      forget();
      history.replaceState(null, "", window.location.pathname);
      fail("Signed out",
           "Open your dashboard link again to get back in.");
    }

    signOut.addEventListener("click", function () {
      // No dialog in the markup is no reason to trap a creator in here.
      if (!bye || !byeGo) return doSignOut();
      askBye(true);
    });
    if (byeGo) byeGo.addEventListener("click", doSignOut);
    if (byeNo) byeNo.addEventListener("click", function () { askBye(false); });
    if (byeVeil) byeVeil.addEventListener("click", function () { askBye(false); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && bye && !bye.hidden) askBye(false);
    });
  }

  /* ══════════════════════════════════════════════════════
     VIDEOS

     The creator submits a link; MacroSnap records the view count and
     decides. Everything here is read-only except the submit form.
     ══════════════════════════════════════════════════════ */

  var VIDEOS_ENDPOINT = "/api/creator-videos";

  var vidForm  = document.getElementById("crVidForm");
  var vidRail  = document.getElementById("crVidRail");
  var vidNote  = document.getElementById("crVidNote");
  var vidEmpty = document.getElementById("crVidEmpty");

  var currentToken = "";
  // The per-view rate from the creator's terms, so a card can show a
  // running figure before a decision freezes one. null when they are not
  // paid per view, and the card then leads on views instead.
  var ratePer1k = null;
  var payModel = null;

  function videosCall(payload) {
    return fetch(VIDEOS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (r) {
      return r.json()["catch"](function () { return {}; }).then(function (data) {
        if (!r.ok) {
          var err = new Error(data.error || ("HTTP " + r.status));
          err.code = data.error;
          throw err;
        }
        return data;
      });
    });
  }

  // "in 14 hours" / "in 2 days" / "overdue". Deliberately coarse: an exact
  // countdown invites arguments about minutes.
  function until(iso) {
    if (!iso) return "";
    var ms = new Date(iso).getTime() - Date.now();
    if (isNaN(ms)) return "";
    if (ms <= 0) return "any time now";
    var hours = Math.round(ms / 3600000);
    if (hours < 1) return "within the hour";
    if (hours < 36) return "in " + hours + " hour" + (hours === 1 ? "" : "s");
    return "in " + Math.round(hours / 24) + " days";
  }

  var PLATFORM_LABEL = { tiktok: "TikTok", reels: "Reels", shorts: "Shorts" };

  // status, as the creator should read it. 'pending' is two different
  // things depending on whether the counting window has closed.
  function counting(v) {
    return !!v.window_closes_at && Date.now() < new Date(v.window_closes_at).getTime();
  }

  function statusOf(v) {
    if (v.status === "accepted") return { label: "Accepted", tone: "ok" };
    if (v.status === "rejected") return { label: "Rejected", tone: "no" };
    // Two phases before a decision, and the creator should know which:
    // views are still being counted, or counting is done and we are
    // deciding. The label above the spinner clocks whichever is running.
    return { label: counting(v) ? "In Counting" : "In Review", tone: "wait" };
  }

  function noteFor(v, st) {
    if (v.status === "rejected") return v.reject_reason || "Does not meet clause 3.3";
    if (v.status === "accepted") return "Cleared to your balance";
    // Nothing while there is no count yet: the label above the spinner is
    // already the countdown, and saying it twice on one card is noise.
    if (v.views === null || v.views === undefined) return "";
    return "Decision due " + until(v.review_ends_at);
  }

  // A rate only counts if it is a real positive number: 0, null, "" or a
  // stray string all mean "not paid per view", and the card leads on views.
  function hasRate() {
    return typeof ratePer1k === "number" && isFinite(ratePer1k) && ratePer1k > 0;
  }

  function onDate(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  // d/h/m/s, dropping leading units once they are spent so the label stays
  // short on a narrow card: "2d 04h 11m 09s" becomes "11m 09s" at the end.
  function clock(ms) {
    var t = Math.floor(ms / 1000);
    var d = Math.floor(t / 86400); t -= d * 86400;
    var h = Math.floor(t / 3600);  t -= h * 3600;
    var m = Math.floor(t / 60);    t -= m * 60;
    if (d > 0) return d + "d " + pad2(h) + "h " + pad2(m) + "m " + pad2(t) + "s";
    if (h > 0) return h + "h " + pad2(m) + "m " + pad2(t) + "s";
    return m + "m " + pad2(t) + "s";
  }

  // The label clocks whichever deadline is currently running: the counting
  // window first, then the review. The pill beside it is repainted from the
  // same tick, so the phase and its clock can never disagree, and the
  // changeover happens on its own without a reload.
  function paintPendingLabel(node) {
    var closes = Date.parse(node.getAttribute("data-window-ends") || "");
    var ends   = Date.parse(node.getAttribute("data-review-ends") || "");
    var now = Date.now();
    var inCount = !isNaN(closes) && now < closes;
    var target = inCount ? closes : ends;

    // Past the review deadline the video is accepted by default under
    // clause 4.2, so "due now" is the honest read rather than "overdue".
    node.textContent = isNaN(target) ? "" : (now >= target ? "Due now" : clock(target - now));

    var card = node.parentNode;
    var pill = card && card.querySelector(".vid-pill");
    if (pill) pill.textContent = inCount ? "In Counting" : "In Review";
  }

  // One timer for the whole rail, reading the DOM each second, so cards
  // being redrawn can never leave a stray interval behind.
  var ticker = null;
  function syncTicker() {
    var nodes = document.querySelectorAll(".vid-card-label-wait");
    if (!nodes.length) {
      if (ticker) { clearInterval(ticker); ticker = null; }
      return;
    }
    if (ticker) return;
    ticker = setInterval(function () {
      var live = document.querySelectorAll(".vid-card-label-wait");
      if (!live.length) { clearInterval(ticker); ticker = null; return; }
      for (var i = 0; i < live.length; i++) paintPendingLabel(live[i]);
    }, 1000);
  }

  function capitalise(t) {
    return typeof t === "string" && t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  }

  function money_(n) {
    return "$" + Number(n).toLocaleString(undefined, {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function videoCard(v, number) {
    var st = statusOf(v);

    var wrap   = el("div", "vid");
    var phone  = el("div", "vid-phone");
    var screen = el("div", "vid-screen");

    // The platform's own thumbnail, behind everything. An <img> rather
    // than a CSS background so a format the browser will not decode
    // (TikTok serves HEIC, which Chrome does not render) can remove
    // itself and leave the plain dark screen.
    if (typeof v.thumbnail_url === "string" && /^https:\/\//i.test(v.thumbnail_url)) {
      var bg = document.createElement("img");
      bg.className = "vid-bg";
      bg.src = v.thumbnail_url;
      bg.alt = "";
      bg.setAttribute("aria-hidden", "true");
      bg.addEventListener("error", function () { bg.remove(); });
      screen.appendChild(bg);
    }

    // Counted from the oldest, so a creator's first video is Vid 1 and
    // the number never changes as they post more. The rail runs newest
    // first, so these descend left to right.
    if (number) screen.appendChild(el("span", "vid-num", "Vid " + number));

    var plat = el("span", "vid-chip", PLATFORM_LABEL[v.platform] || v.platform);
    screen.appendChild(plat);

    var card = el("div", "vid-card");

    // views === null means NOT LOOKED UP YET. It is never zero, and must
    // never render as "0", which the creator would read as "nobody watched".
    var counted = v.views !== null && v.views !== undefined;

    // An accepted video with no count but a frozen figure was paid a flat
    // fee (added by hand by the owner, never looked up). It is decided, so
    // no ring and no countdown: show what was paid, whatever the rate. Only
    // when views is null, so a counted video on a no-rate creator, frozen at
    // $0.00, still leads on its views as before.
    var flatFee = !counted && v.status === "accepted" &&
      v.earnings_usd !== null && v.earnings_usd !== undefined;

    // While the spinner is up there is no figure for the label to name,
    // so the space carries the thing the creator actually wants to know:
    // how long until they get an answer.
    var label = el("span", "vid-card-label");
    if (flatFee) {
      label.textContent = "Earnings";
    } else if (counted) {
      label.textContent = hasRate() ? "Earnings" : "Views";
    } else {
      label.classList.add("vid-card-label-wait");
      label.setAttribute("data-window-ends", v.window_closes_at || "");
      label.setAttribute("data-review-ends", v.review_ends_at || "");
      paintPendingLabel(label);
    }
    card.appendChild(label);
    if (flatFee) {
      var fee = el("span", "vid-card-n", money_(Number(v.earnings_usd)));
      fee.style.color = "var(--accent)";
      card.appendChild(fee);
    } else if (counted && hasRate()) {
      // An accepted or rejected video has a frozen figure on the row; use
      // that, never a recomputation, because it is what was actually paid.
      var amount;
      if (v.status === "rejected") amount = 0;
      else if (v.earnings_usd !== null && v.earnings_usd !== undefined) amount = Number(v.earnings_usd);
      else amount = (Number(v.views) / 1000) * ratePer1k;

      var money = el("span", "vid-card-n", money_(amount));
      if (v.status === "accepted") money.style.color = "var(--accent)";
      if (v.status === "rejected") money.style.color = "#7E7E7E";
      card.appendChild(money);
    } else if (counted) {
      card.appendChild(el("span", "vid-card-n", Number(v.views).toLocaleString()));
    } else {
      // A turning ring, not a "0" and not a dash: the count has not been
      // looked up yet, which is a different thing from a count of zero.
      var wait = el("span", "vid-spin");
      wait.setAttribute("role", "img");
      wait.setAttribute("aria-label", "Views not counted yet");
      card.appendChild(wait);
    }

    // Nothing under the spinner: the ring already says "no number yet",
    // and a caption repeating it only crowds the card.
    var sub = "";
    if (counted) {
      sub = hasRate()
        ? Number(v.views).toLocaleString() + " views"
        : (v.status === "rejected" ? "No earnings" : "views counted");
    }
    if (sub) card.appendChild(el("span", "vid-card-sub", sub));

    var pill = el("span", "vid-pill vid-pill-" + st.tone, st.label);
    card.appendChild(pill);

    screen.appendChild(card);
    screen.appendChild(el("span", "vid-screen-note", noteFor(v, st)));
    phone.appendChild(screen);
    wrap.appendChild(phone);

    var foot = el("div", "vid-foot-row");
    // Capitalised here but not in when() itself: the same helper writes
    // "last used yesterday" mid-sentence above, where a capital would be
    // wrong. On a card the date stands alone, so it reads as a label.
    var rel = capitalise(when(v.posted_at));
    var exact = onDate(v.posted_at);
    foot.appendChild(el("span", "vid-date", rel));
    // Past a month when() already returns a date, so printing it twice
    // would just repeat itself.
    if (exact && exact !== rel) foot.appendChild(el("span", "vid-date-exact tiny", exact));

    // Only ever link out to a vetted https URL, whatever the row holds.
    var safe = typeof v.video_url === "string" && /^https:\/\//i.test(v.video_url);
    if (safe) {
      var a = el("a", "vid-open", "Open post ↗");
      a.href = v.video_url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      foot.appendChild(a);
    }
    wrap.appendChild(foot);

    return wrap;
  }

  /* ── Skeletons ───────────────────────────────────────────
     The rail is painted twice: once with the submit slot alone while the
     list is in flight, then again with the cards. Without these the slot
     sits by itself and reads as "you have no videos" until the answer
     lands, which is the one thing it does not mean. */

  function skeletonCard() {
    var wrap = el("div", "vid vid-skel");
    wrap.setAttribute("aria-hidden", "true");
    var phone = el("div", "vid-phone");
    var screen = el("div", "vid-screen");
    screen.appendChild(el("span", "vid-skel-chip vid-skel-chip-l"));
    screen.appendChild(el("span", "vid-skel-chip vid-skel-chip-r"));
    var card = el("div", "vid-card");
    card.appendChild(el("span", "vid-skel-line vid-skel-sm"));
    card.appendChild(el("span", "vid-skel-line vid-skel-lg"));
    card.appendChild(el("span", "vid-skel-line vid-skel-md"));
    screen.appendChild(card);
    phone.appendChild(screen);
    wrap.appendChild(phone);
    var foot = el("div", "vid-foot");
    foot.appendChild(el("span", "vid-skel-line vid-skel-sm"));
    wrap.appendChild(foot);
    return wrap;
  }

  function clearCards() {
    if (!vidRail) return;
    // The submit slot lives in the markup and must survive a redraw.
    var old = vidRail.querySelectorAll(".vid:not(.vid-next)");
    for (var i = 0; i < old.length; i++) old[i].remove();
  }

  function reducedMotion() {
    return !!(window.matchMedia &&
              window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  // The entry animation in reverse, unwinding from the right so the rail
  // empties the way it filled. Resolves once the last card has gone, which
  // is when the skeletons can take their place.
  function fadeOutCards() {
    var cards = vidRail
      ? [].slice.call(vidRail.querySelectorAll(".vid:not(.vid-next)"))
      : [];
    if (!cards.length) return Promise.resolve();

    var reduce = reducedMotion();
    var step = reduce ? 0 : 40;
    var last = 0;
    cards.forEach(function (c, i) {
      var delay = Math.min(cards.length - 1 - i, 7) * step;
      if (delay > last) last = delay;
      c.classList.remove("vid-in");
      c.style.setProperty("--out", delay + "ms");
      c.classList.add("vid-out");
    });
    return new Promise(function (done) {
      setTimeout(done, last + (reduce ? 130 : 240));
    });
  }

  // `n` cards' worth of placeholder. Three is a guess at the count, which
  // is all it can be before the list arrives.
  function showSkeletons(n) {
    if (!vidRail) return;
    clearCards();
    if (vidEmpty) vidEmpty.hidden = true;
    for (var i = 0; i < (n || 3); i++) vidRail.appendChild(skeletonCard());
  }

  // One card at the newest end, for a video just submitted. It stands in
  // for the real card until the reloaded list replaces it.
  function showSubmittedSkeleton() {
    if (!vidRail) return;
    if (vidEmpty) vidEmpty.hidden = true;
    var slot = vidRail.querySelector(".vid-next");
    var skel = skeletonCard();
    if (slot && slot.nextSibling) vidRail.insertBefore(skel, slot.nextSibling);
    else vidRail.appendChild(skel);
  }

  function renderVideos(list) {
    if (!vidRail) return;
    clearCards();

    if (!list.length) {
      if (vidEmpty) vidEmpty.hidden = false;
      return;
    }
    if (vidEmpty) vidEmpty.hidden = true;

    // The list arrives newest first, so the oldest is number 1.
    var total = list.length;
    list.forEach(function (v, i) {
      var card = videoCard(v, total - i);
      // A short stagger from the left, so the rail arrives as a sequence
      // rather than all at once where the skeletons were. Capped, because
      // a creator with twenty videos should not wait on the twentieth.
      card.classList.add("vid-in");
      card.style.setProperty("--in", Math.min(i, 7) * 55 + "ms");
      vidRail.appendChild(card);
    });
    syncTicker();


  }

  // Paint first, then try to fill in a missing count.
  //
  // The free Vercel plan runs the capture cron once a day, so a count can
  // lag. "refresh" fetches at most one video whose window has closed and
  // whose count is still missing, and capturing it removes it from that
  // set, so a dashboard with nothing outstanding makes no outbound call.
  // It runs AFTER the list so the rail never waits on it.
  function sweepVideos(token) {
    return videosCall({ token: token, action: "refresh" })
      .then(function (data) {
        if (data.rate_per_1k !== undefined) ratePer1k = data.rate_per_1k;
        if (data.pay_model !== undefined) payModel = data.pay_model;
        paintRate();
        setTourWindow(data.view_window_days, data.review_days);
        renderVideos(data.videos || []);
      })
      ["catch"](function () { /* the painted list stands */ });
  }

  function loadVideos(token) {
    return videosCall({ token: token, action: "list" })
      .then(function (data) {
        if (data.rate_per_1k !== undefined) ratePer1k = data.rate_per_1k;
        if (data.pay_model !== undefined) payModel = data.pay_model;
        // The stats call usually lands first and paints the tile from
        // commission alone; this is where the view rate turns up.
        paintRate();
        setTourWindow(data.view_window_days, data.review_days);
        var list = data.videos || [];
        renderVideos(list);

        var outstanding = list.some(function (v) {
          return (v.views === null || v.views === undefined) &&
                 v.window_closes_at &&
                 Date.now() >= new Date(v.window_closes_at).getTime();
        });
        if (outstanding) sweepVideos(token);
      })
      ["catch"](function () {
        if (vidNote) {
          vidNote.textContent = "Couldn't load your videos just now. Reload to try again.";
          vidNote.className = "vid-note tiny vid-note-bad";
        }
      });
  }

  var SUBMIT_ERRORS = {
    missing_url:      "Paste the link to your posted video.",
    bad_url:          "That doesn't look like a video link. It should start with https://",
    url_too_long:     "That link is too long.",
    bad_platform:     "Pick the platform you posted on.",
    bad_posted_at:    "Tell us when you posted it.",
    posted_in_future: "That time is in the future. Check it.",
    too_late:         "Links must be submitted within 24 hours of posting (clause 3.4). Message us and we'll sort it out.",
    already_submitted:"You've already submitted that link.",
    not_found:        "Your dashboard link isn't valid any more. Ask us for a fresh one.",
    file_too_large:   "That file is too big. Submit the link on its own, or send us the file another way.",
    bad_content_type: "That doesn't look like a video file.",
    bad_size:         "Couldn't read that file's size. Try choosing it again.",
    bad_file_key:     "Something went wrong attaching that file. Try again without it.",
    uploads_unavailable: "File uploads aren't switched on yet. Submit the link on its own."
  };

  // datetime-local wants a local-time string with no zone, so the usual
  // toISOString() is wrong here: it would offset the value by the user's
  // own timezone and silently backdate the post.
  function localNow() {
    var d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  }

  /* ── The submit slot ──────────────────────────────────── */

  var slot        = document.getElementById("crVidSlot");
  var slotWrap    = document.getElementById("crVidNext");
  var openBtn     = document.getElementById("crVidOpen");
  var cancelBtn   = document.getElementById("crVidCancel");
  var busyBox     = document.getElementById("crVidBusy");
  var fileInput   = document.getElementById("crVidFile");
  var fileName    = document.getElementById("crVidFileName");
  var postedAtInput = document.getElementById("crVidPostedAt");

  function slotMode(mode) {
    if (!slot) return;
    if (openBtn) openBtn.hidden = mode !== "idle";
    if (vidForm) vidForm.hidden = mode !== "form";
    if (busyBox) busyBox.hidden = mode !== "busy";
    slot.classList.toggle("is-open", mode === "form");
    slot.classList.toggle("is-busy", mode === "busy");
    if (slotWrap) slotWrap.classList.toggle("is-open", mode === "form");
  }

  function setProgress(pct, label) {
    var bar = document.getElementById("crVidBar");
    var txt = document.getElementById("crVidPct");
    var lab = document.getElementById("crVidBusyLabel");
    if (bar) bar.style.width = pct + "%";
    if (txt) txt.textContent = pct + "%";
    if (lab && label) lab.textContent = label;
  }

  function resetSlot() {
    if (vidForm) vidForm.reset();
    if (fileName) fileName.textContent = "Attach a video file";
    if (postedAtInput) postedAtInput.value = localNow();
    setProgress(0, "Submitting");
    slotMode("idle");
  }

  if (openBtn) {
    openBtn.addEventListener("click", function () {
      if (postedAtInput && !postedAtInput.value) postedAtInput.value = localNow();
      slotMode("form");
      var url = document.getElementById("crVidUrl");
      if (url) url.focus();
    });
  }
  if (cancelBtn) cancelBtn.addEventListener("click", resetSlot);

  if (fileInput && fileName) {
    fileInput.addEventListener("change", function () {
      var f = fileInput.files && fileInput.files[0];
      fileName.textContent = f ? f.name : "Attach a video file";
    });
  }

  /* The file goes STRAIGHT to R2, never through our server: a Vercel
     function body caps out around 4.5 MB. XHR rather than fetch, because
     only XHR reports upload progress. */
  function putToR2(url, headers, file, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("PUT", url, true);
      Object.keys(headers || {}).forEach(function (h) {
        // Content-Length is set by the browser and cannot be assigned;
        // it matches what was signed because it is the same file.
        if (h.toLowerCase() === "content-length") return;
        xhr.setRequestHeader(h, headers[h]);
      });
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 90));
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error("upload_failed"));
      };
      xhr.onerror = function () { reject(new Error("upload_failed")); };
      xhr.send(file);
    });
  }

  if (vidForm) {
    if (postedAtInput && !postedAtInput.value) postedAtInput.value = localNow();

    vidForm.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (!currentToken) return;

      var urlInput = document.getElementById("crVidUrl");
      var platform = document.getElementById("crVidPlatform");
      var file = fileInput && fileInput.files && fileInput.files[0];

      var raw = (postedAtInput && postedAtInput.value) || "";
      var postedAt = raw ? new Date(raw).toISOString() : "";

      if (vidNote) { vidNote.textContent = ""; vidNote.className = "vid-note tiny"; }
      slotMode("busy");
      setProgress(file ? 1 : 30, file ? "Uploading file" : "Submitting link");

      var got = Promise.resolve(null);
      if (file) {
        got = videosCall({
          token: currentToken, action: "upload-url",
          filename: file.name, contentType: file.type || "video/mp4", size: file.size
        }).then(function (signed) {
          return putToR2(signed.url, signed.headers, file, function (pct) {
            setProgress(Math.max(1, pct), "Uploading file");
          }).then(function () { return signed.key; });
        });
      }

      got.then(function (fileKey) {
        setProgress(95, "Submitting link");
        return videosCall({
          token: currentToken, action: "submit",
          url: urlInput ? urlInput.value : "",
          platform: platform ? platform.value : "",
          postedAt: postedAt,
          fileKey: fileKey || undefined,
          fileBytes: file ? file.size : undefined,
          fileType: file ? (file.type || "video/mp4") : undefined
        });
      }).then(function () {
        setProgress(100, "Done");
        if (vidNote) {
          vidNote.textContent = "Submitted. We'll record the views once the window closes.";
          vidNote.className = "vid-note tiny vid-note-ok";
        }
        resetSlot();
        // The card goes up now, not when the reloaded list arrives, so
        // the video a creator just submitted is on screen immediately.
        showSubmittedSkeleton();
        return loadVideos(currentToken);
      })["catch"](function (err) {
        if (vidNote) {
          vidNote.textContent = SUBMIT_ERRORS[err.code] ||
            (err.message === "upload_failed"
              ? "The file didn't upload. Try again, or submit the link without it."
              : "Couldn't submit that just now. Try again in a minute.");
          vidNote.className = "vid-note tiny vid-note-bad";
        }
        // Back to the form with what they typed, not to a blank slot.
        slotMode("form");
      });
    });
  }

  /* ══════════════════════════════════════════════════════
     Stat info popups

     A button rather than a hover target: hover does not exist on a
     phone and Tab cannot reach it. One open at a time.
     ══════════════════════════════════════════════════════ */

  function closePops(except) {
    var tiles = document.querySelectorAll(".stat");
    for (var i = 0; i < tiles.length; i++) {
      var btn = tiles[i].querySelector(".stat-i");
      var pop = tiles[i].querySelector(".stat-pop");
      if (!btn || !pop || tiles[i] === except) continue;
      pop.hidden = true;
      btn.setAttribute("aria-expanded", "false");
    }
  }

  (function wirePops() {
    var tiles = document.querySelectorAll(".stat");
    for (var i = 0; i < tiles.length; i++) {
      (function (tile) {
        var btn = tile.querySelector(".stat-i");
        var pop = tile.querySelector(".stat-pop");
        if (!btn || !pop) return;

        // Toggle on whether it is PINNED, not on whether it is visible:
        // hovering first already made it visible, and reading that would
        // make a hover-then-click close the thing it just opened.
        btn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          var pinned = btn.getAttribute("aria-expanded") === "true";
          closePops(tile);
          pop.hidden = pinned;
          btn.setAttribute("aria-expanded", pinned ? "false" : "true");
        });
        // Hovering still works on a pointer device, without stealing the
        // click state from someone who tapped it open.
        tile.addEventListener("mouseenter", function () {
          if (btn.getAttribute("aria-expanded") !== "true") pop.hidden = false;
        });
        tile.addEventListener("mouseleave", function () {
          if (btn.getAttribute("aria-expanded") !== "true") pop.hidden = true;
        });
      })(tiles[i]);
    }
    document.addEventListener("click", function () { closePops(null); });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") closePops(null);
    });
  })();

  /* ══════════════════════════════════════════════════════
     First-launch tutorial

     Shown once per browser. localStorage can throw or come back empty
     in a private window, in which case it simply shows again: an extra
     showing is a far smaller problem than a crash on load.
     ══════════════════════════════════════════════════════ */

  var TOUR_KEY = "ms-creator-tour-seen";

  var tour = document.getElementById("crTour");
  var tourStep = 1;

  function tourSeen() {
    try { return localStorage.getItem(TOUR_KEY) === "1"; } catch (e) { return false; }
  }
  function markTourSeen() {
    try { localStorage.setItem(TOUR_KEY, "1"); } catch (e) {}
  }

  function days(n) {
    var d = parseInt(n, 10);
    return isFinite(d) && d >= 1 ? d + (d === 1 ? " day" : " days") : "";
  }

  // Both periods are per-creator, so every place that quotes them reads
  // the creator's own terms. They arrive with the video list, which may
  // land after the tutorial has opened, so this updates them in place.
  // Taken from the terms rather than from a video, so they are right for
  // a creator who has submitted none.
  function setTourWindow(windowDays, reviewDays) {
    var w = days(windowDays);
    if (w) { setText("crTourWindow", w); setText("crVidWindow", w); }
    var r = days(reviewDays);
    if (r) setText("crVidReview", r);
  }

  function paintTour() {
    var one = tourStep === 1;
    document.getElementById("crTourStep1").hidden = !one;
    document.getElementById("crTourStep2").hidden = one;
    document.getElementById("crTourDot1").classList.toggle("is-on", one);
    document.getElementById("crTourDot2").classList.toggle("is-on", !one);
    document.getElementById("crTourCount").textContent = "Step " + tourStep + " of 2";
    document.getElementById("crTourBack").hidden = one;
    document.getElementById("crTourNext").textContent = one ? "Next" : "Got it";
  }

  function closeTour() {
    if (!tour || tour.hidden) return;
    tour.hidden = true;
    markTourSeen();
    openRules();
  }

  /* General rules: follows the tutorial however it was closed, so it is
     seen exactly as often, once per browser. */
  var rules = document.getElementById("crRules");

  function closeRules() {
    if (rules) rules.hidden = true;
  }
  function openRules() {
    if (!rules) return;
    rules.hidden = false;
    var ok = document.getElementById("crRulesOk");
    if (ok) ok.focus();
  }

  function openTour() {
    if (!tour) return;
    tourStep = 1;
    paintTour();
    tour.hidden = false;
    var next = document.getElementById("crTourNext");
    if (next) next.focus();
  }

  if (tour) {
    document.getElementById("crTourNext").addEventListener("click", function () {
      if (tourStep === 1) { tourStep = 2; paintTour(); } else { closeTour(); }
    });
    document.getElementById("crTourBack").addEventListener("click", function () {
      tourStep = 1; paintTour();
    });
    document.getElementById("crTourSkip").addEventListener("click", closeTour);
    document.getElementById("crTourVeil").addEventListener("click", closeTour);
    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape") return;
      if (!tour.hidden) closeTour();
      else if (rules && !rules.hidden) closeRules();
    });
  }
  if (rules) {
    document.getElementById("crRulesOk").addEventListener("click", closeRules);
    document.getElementById("crRulesVeil").addEventListener("click", closeRules);
  }

  /* ── Start ────────────────────────────────────────────── */

  var initial = tokenFromHash() || remembered();
  if (initial) {
    go(initial);
  } else {
    fail("You need your dashboard link",
         "Open the link we emailed you when you joined the program. It's the whole address, including the part after the #.");
  }
})();
