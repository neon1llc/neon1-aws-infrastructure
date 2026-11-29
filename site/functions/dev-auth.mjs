// site/functions/dev-auth.mjs - dev.neon1.tech's sign-in, a Lambda@Edge origin-request function on
// /__signin and /__auth only (site-dev/main.tf).
//   1. /__signin?k=<link key>, a private address that only changes when someone changes it on
//      purpose, asks for an email. All the forms are neon1's own, so password managers and
//      keyboards can fill them. A device already signed in goes straight home. Without the key
//      it's a 404.
//   2. Then 1NEON's steps (neon1-1NEON apps/api/src/auth.ts), on this page: an email with a passkey
//      chooses the passkey or a code; any other is mailed a code at once. Passkeys belong to
//      dev.neon1.tech, so Cognito's own page on auth-dev can't use them.
//   3. The email's link is /__auth#code=<code>. It finishes the sign-in in the browser that asked
//      for the code, which holds the email and Cognito's session in a short-lived signed cookie.
//   Any way in, a person in the dev-access group gets the 30-day n1dev cookie that dev-gate.js
//   checks on every other request.
// Every failure is the same not-found page dev-gate.js gives.
// Lambda@Edge has no environment variables: config.json beside this file is written by Terraform.

import crypto from "node:crypto";
import { readFileSync } from "node:fs";


// Cookie names and lifetimes; n1dev's format must match dev-gate.js's sign()
const GATE = "n1dev";
const PENDING = "n1code";
// Longer than Cognito keeps its session (3 minutes), which is what really ends the code
const FIVE_MINUTES = 300;
const THIRTY_DAYS = 2592000;
// How long fetched keys are reused, so a new link or a sign-out-all takes effect within a minute
const KEY_CACHE_MS = 60000;


// --- Small helpers ---


const b64url = (buf) => Buffer.from(buf).toString("base64url");
const hmac = (key, text) => crypto.createHmac("sha256", key).update(text).digest("hex");

/** Equal strings, compared in constant time (hashing first evens out the lengths) */
function same(a, b) {
  const h = (s) => crypto.createHash("sha256").update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

/** The request's cookies as name -> value (last one wins) */
function cookies(request) {
  const out = {};
  for (const h of request.headers.cookie || []) {
    for (const part of h.value.split(";")) {
      const i = part.indexOf("=");
      if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return out;
}

/** A Lambda@Edge response header list */
const header = (key, value) => [{ key, value }];

// The not-found page; must match NOT_FOUND in site-router.js (a test checks)
const NOT_FOUND = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>neon1 · not found</title><meta name="robots" content="noindex">' +
  '<link rel="stylesheet" href="/shared/neon1.css"><link rel="stylesheet" href="/shared/not-found.css">' +
  '</head><body><canvas id="rain" aria-hidden="true"></canvas><canvas id="lens" aria-hidden="true"></canvas>' +
  '<main class="nf glass glass-pane"><h1 class="glitch" data-text="404">404</h1>' +
  '<p>There\'s nothing at this address.</p><a href="https://neon1.tech/">Back to neon1.tech</a></main>' +
  '<script type="module" src="/shared/not-found.js"></script></body></html>';

/** The not-found page dev-gate.js gives, never cached and never indexed */
function closed() {
  return {
    status: "404",
    statusDescription: "Not Found",
    headers: {
      "content-type": header("Content-Type", "text/html; charset=utf-8"),
      "cache-control": header("Cache-Control", "no-store"),
      "x-robots-tag": header("X-Robots-Tag", "noindex, nofollow"),
    },
    body: NOT_FOUND,
  };
}

/** A no-store redirect that sets the given cookies */
function redirect(location, setCookies, status = "302") {
  return {
    status,
    statusDescription: status === "303" ? "See Other" : "Found",
    headers: {
      location: header("Location", location),
      "cache-control": header("Cache-Control", "no-store"),
      "set-cookie": setCookies.map((value) => ({ key: "Set-Cookie", value })),
    },
  };
}

/** The ID token's claims. It comes straight from Cognito's token endpoint over TLS, so the
 * connection vouches for it (OpenID Connect Core 3.1.3.7); its contents are still checked */
function claims(idToken) {
  return JSON.parse(Buffer.from(String(idToken).split(".")[1] || "", "base64url").toString("utf8"));
}


// --- The sign-in card ---


// Its styles and script go in the page as they are, so the header policy can allow exactly them
const CSS = readFileSync(new URL("./signin.css", import.meta.url), "utf8");
const JS = readFileSync(new URL("./signin.js", import.meta.url), "utf8");

// The dev mark "DE>" (neon1's brand set): the > at the letters' height, as wide as D. The tab shows the > alone,
// with no ground: brand green in a light browser, Matrix green in a dark one (the PNGs by media query, the SVG, last, by its own)
const MARK = '<svg class="mark" viewBox="2 17.5 68 29" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 20V44H8.5a12 12 0 0 0 0-24ZM39 20H29V44H39M29 32H37M47.5 20L67.5 32L47.5 44"/></svg>';
const TAB_SVG = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="7.5 7.5 49 49"><style>path{stroke:#327641}@media (prefers-color-scheme:dark){path{stroke:#6CFFA8}}</style><path d="M15.333 12L48.666 32L15.333 52" fill="none" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></svg>');
const TAB_LIGHT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAE0ElEQVR4nNSaX2zTVRTHz/n1z8YYiWLMukVcFw1ki7K2i1FTdS0PIg8oiRiJ+OADyQiLD462bJnEPjlph8IMbPMPD4YHow8+oyLdlBLBrVNwgDBXE5H6Z6KMFujo73B+ywpt17H+bttfyydZ0nvT++s993zvOefe3/SQhdUu5+M6pC5EfIEIfgOk/ktVsDfsDVyDMgMzO2wuRxtIOJDZrxiCJL8x2jv0BZQRaQbYPI4nuOvYnYfQISSpfcT/zQSUAVJai6Bt8SG4lpDOW92OnhZvSxWUmDQDCMAEOcL7o1OOLTtrcbe+BCUkzQDW01lQAQI+IKH0mdXj+Hq1x7kKSkDaHrBuX1MPOvoVM6WVC0Qz7JY9WHXZO+IdiYFG6FIbkWOT/9fa6ydZSxtYIqjqSYjKs+wUr3it9mnzH5Gj4VOgAVknadvhXEsyDLIJ9SAIEQVATrSHdn87DkVEl63z4tHwRHVLY3+FYSbBTSW06kEl7EAzSthmsjfcs7zZHPz7RDgORWBRmVg6HWZMQB9PaD0IQxdBBs9ob+AgFJicdd7sXvOshPIgRx4zCMJhOoiQ2DLqGz4NBUKX6xf/DE5OVNsaB4yGeByJZYVoAJXwaq0Akraanmq4r9pWE/z3+IXrkCfqIs0cj3Q8s8Kol/p4+AYQhGurvzije8Z8gU9g1jliCBmQRJGVDmg/P+UhEIRnfvwGJrac3DV8EgTIywCFJm+TsTJa4+IndXNTrDYiSPD4QTlO3WN7Av+pGZq3AUkUWRl00nscrV4EUYj+IYTOkC9wAHKUVcEMSNLsaXXqQOrnj8K1kSIrWUps/fGd4dBi3y24AbN4HXpbFDt4k+7ksFsNArARMnvkw6t6XfeZnsNTC32vOAbMYfXY65AM73LIfRnEmQKZujkJfgBZZFVUA5IospJAGuAfWwmCKElw+mps3fn3v7+c2q+JAUksboeLJeXlInEpCEBAP/AGfyy1L+dMXAgiwXBwud18QAdYx0Y8Ciph4+tqnmw4x8+5lTPUH1zyZNwfiIT8RzYTJlpZFj+DSiSkjWltKBEoc0VFXKWqhPNEIrWtus7Plya3w1SJ0MsmbBbZgFxDfZfa1tQDyibmyf+iTB5EIDolk/Gj1C5NPGB1O1uV60nehI0giBJGOak9f6bny2hqf1ENUBIZgGE3S2VTHhF7NpGFFkhkxTEgWUpAgUoJn4alhNbFXME8MCeXvbziG0EUgXI6bwOUA40xdv92BOlNyPdAMwPaHmjK4Ugp5IHbh3oq+aFelQEPv76uYtmSmAcJu9h5S0AElgvrfN/0tdjOzNJYhLv+YmtRD9y+WqT1wluGKMKzd4eKcLW4oAFmr6Py3ih2oUwePhJWghB0gwD7rkfhrfH9gStQBLJfr7sdz/EPD+R7vY4obyukXLIxzwMWl/MVLgEO8uSF9MLR5QJI5OJk9CloQNokW3bYH+RydfJuesWU5gGZDG6RybPHDicQ23/yHVH1krAQZEpIVQHGE/+dtd4x5h/6HEpE5mpP5TKI43mc/3qkqulVpZy8QroHZPiYTdp0pwG86l8Rye1j/uFzUAbMizQWj3Mbu2VfZn+5/rPHvIstfr97otZuPsRLbeKospJXPMyfd11aCq+efntIk3e/argJAAD//6+tUQgAAAAGSURBVAMAHwDrV/adwtcAAAAASUVORK5CYII=";
const TAB_DARK = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAECUlEQVR4nNSaX2hTVxzHv78ktnX6PGRsq7Ax2ftgYy+yl/2BuX9qmq57cCDTJe1gru2UTubDYC+61bZJnfMfIjZGxAdBEBV9EAVffPAf/ldQFLGg0qq05v78HuzF3Jia3JPkJvlAcnNP7rnnfM/5nr/3RlCAhI58CMgqAb5W6A0GDY/jyfpt8uMT1BmSHxDX9LIQsCE/fErIr0lp34s6wiOgS9MfKXCiSJwDjJQYlNgV1AGh3BMHWFZCnM8o8nKnpv/+Sfe9hhoT8p7qHJTOyiaMXaCQxaghHgECuQBfyJv8yiQ0fehnzcxDDfC0gYTuaRVMXGVwCD5hI59kvP5JzFqzURY8QkB4MpqUhTfo7yVq8uMT1t4MlkbPDIxfZI3EEBBSKLBTd7GhOv8xU62w56ggxN4qeg5VRKb7o0v3NyserGJV/E4hLbDjKeMPKEJ/piQ6hiogxS5YriNzw5ABXrgA1uhturV3SNp2oMIUFeDCEfpTXkxbYS4sYUM/rpClKYmdR4UoWYBhyla9Zp7E05mwgJbK8jsZQnb1oPzwEGXiS4BLXEfeCtFW/PkNLGFt3DW2SiK6HSK+ez0XKwEuxlbsh1P8+Q6s0ZNAeOmQRE/DgrIEGBZrpul1ZLt5qz7ezGpuZGxl2lcEzX398u19P3HLFuBibMXu9l/ecCEsoa3uMf7KIcS2lGqriglwieuuTwQ6zBuXMTfSk4y/fFDaTxW7suICDGv0SOQe7q5gia5mArNhhTrscv8HmvqS8t3odFdVRYBLp468wcM/TKYNlrAQRimkL4W2jYVsVVUBLlO22sDE3oMlZhDk2PFF/tjhe9psQ0rajiQlxjahPfyMwwJ2EB8rwofzwwMR4DIk7WsdhN+liJ2wQj6gLb/PDQlUgIGz0jsU0kFfz6ctzsInbASLcs8DF/AiYUdpi9vwTzb3JIKAiWtmjsBZy5LsgAUUfSz3PNAaoH+7mfmLYpl5cqYFE5tyAwLpRrs0M9+BY0bn92GJ6UaB5q/yB7WqD2RsrOuYiPUivyYDWUNPJYKezFWsF3puF6xn5hfBkppMp58vaPQ3Jv9Hwy1oGnZJ2bCL+obeVqnXja2ivVAlthZZ6nc4h+nhmqDiW4vTCliiW1tmYSator3MfNmbu8kqbe4WFBDXnZ+zxMwSsLWMjuoon7nFK2mXQrwkwKx46NMdYplzlvgtHrpplzQCwJPJXzTztoPstUZ6xOSpAU55e+wyj8Nc6yaGJerzIWH5RLwZ0Xniyzl6k4JX0C67USPy2oCMojQmKHbdJGb/FaRdCuERwOnBZmbslYsP/n8wDCcxIB2XUAe85Bc+eY/zkMwPb4iXPVzMSx/sw81+/5dsoNfNFGIMj/vr8XWbZwAAAP//paJv5wAAAAZJREFUAwB+u6iuozkVPgAAAABJRU5ErkJggg==";
const TAB = `<link rel="icon" href="${TAB_LIGHT}" type="image/png" sizes="48x48" media="(prefers-color-scheme: light)">` +
  `<link rel="icon" href="${TAB_DARK}" type="image/png" sizes="48x48" media="(prefers-color-scheme: dark)">` +
  `<link rel="icon" href="${TAB_SVG}" type="image/svg+xml">`;
const LOGO = '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6a24 24 0 0 1 24 24v30M6 12a18 18 0 0 1 18 18v30M6 18a12 12 0 0 1 12 12v30M6 24a6 6 0 0 1 6 6v30"/><path d="M34 6a24 24 0 0 1 24 24v30M34 12a18 18 0 0 1 18 18v30M34 18a12 12 0 0 1 12 12v30M34 24a6 6 0 0 1 6 6v30"/></svg>';
const SUN = '<svg class="theme-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></svg>';
const MOON = '<svg class="theme-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.6A8.2 8.2 0 0 1 9.4 4a8.2 8.2 0 1 0 10.6 10.6Z"/></svg>';
const BUG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 5.2V4a2.5 2.5 0 0 1 5 0v1.2M4.4 6.2h7.2v3.6a3.6 3.6 0 0 1-7.2 0zM8 6.4v7M1.8 7.6l2.6.9M14.2 7.6l-2.6.9M2.2 12.2l2.5-1.2M13.8 12.2 11.3 11"/></svg>';
const TALK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3h11v7.2H8.4L5.2 13v-2.8H2.5zM5.4 5.8h5.2M5.4 7.6h3.2"/></svg>';

// Pages dev's gate doesn't serve to strangers are the public site's
const SITE = "https://neon1.tech";
const SEP = '<span class="sep" aria-hidden="true">\\</span>';
const out = (href, text, cls = "", icon = "", label = "") => `<a class="ext${cls}" href="${href}" target="_blank" rel="noopener"${label ? ` aria-label="${label}"` : ""}>${icon}<span class="ext-end">${text}</span></a>`;
const page = (policy, text) => `<a href="${SITE}/knowledge/${policy}/" target="_blank" rel="noopener">${text}</a>`;

/** The legal strip under the panel, as on 1NEON's public pages */
const foot = () => '<footer class="pub-foot"><div class="legal"><div class="foot-meta">' + out(`${SITE}/`, "neon1.tech") +
  '<p class="look-pick" role="group" aria-label="Theme"><span class="look-lead" aria-hidden="true">theme</span><button class="look-opt" type="button" data-look="matrix">matrix</button>' + SEP + '<button class="look-opt" type="button" data-look="sentinel">sentinel</button></p></div>' +
  `<span class="owner">© ${new Date().getFullYear()} neon1 LLC, New York${SEP}${page("company/registration", "state registration")}</span>` +
  `<span class="policies">${page("policies/privacy", "privacy")}${SEP}${page("policies/cookies", "browser storage")}${SEP}${page("policies/terms", "terms")}</span>` +
  '<span class="report-links"><span class="report-lead">report</span>' + out(`${SITE}/report-bug/?from=dev`, "bug", " report-bug", BUG, "report a bug") + SEP + out(`${SITE}/feedback/?from=dev`, "feedback", " report-feedback", TALK, "report feedback") + '</span></div></footer>';

/** Text made safe for HTML, quotes included */
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** The private sign-in screen: the bar, one panel holding the given step, and the legal strip */
function card(panel, setCookie) {
  const body = '<!doctype html><html lang="en" data-style="sentinel" data-theme="awake"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="referrer" content="no-referrer">' +
    `<title>Sign in · neon1 dev</title><meta name="robots" content="noindex">${TAB}` +
    '<link rel="stylesheet" href="/shared/neon1.css"><style>' + CSS + '</style><script type="module">' + JS + '</script></head><body><main class="signin">' +
    '<canvas id="rain" aria-hidden="true"></canvas><canvas id="lens" aria-hidden="true"></canvas><div class="veil"></div>' +
    `<header class="n1-bar pub-bar alone"><div class="n1-inner"><a class="n1-logo" href="${SITE}/" aria-label="neon1.tech home">${LOGO}<span><span class="ne">neon</span><span class="one">1</span></span></a>` +
    `<button class="theme-sw" type="button" role="switch" aria-checked="false" aria-label="Dark mode" title="light or dark">${SUN}${MOON}<span class="theme-knob" aria-hidden="true"></span></button></div></header>` +
    '<div class="panel">' + MARK + '<h1 class="signin-h">neon1 dev</h1>' + panel + '</div>' +
    foot() + '</main></body></html>';
  const headers = {
    "content-type": header("Content-Type", "text/html; charset=utf-8"),
    "cache-control": header("Cache-Control", "no-store"),
  };
  if (setCookie) headers["set-cookie"] = header("Set-Cookie", setCookie);
  return { status: "200", statusDescription: "OK", headers, body };
}

const notice = (text) => (text ? `<p class="notice" role="alert">${esc(text)}</p>` : "");

// Where the email's link lands: signin.js moves the code from the address into this form and sends it
const linkStep = () => '<p class="signin-lead">Signing you in.</p>' +
  '<form class="stack" name="link" method="post"><input type="hidden" name="code"><button class="btn" type="submit">Sign in</button></form>';

const linkOver = (problem) => notice(problem) + '<p class="next-hint">Open your dev sign-in link to get a new code.</p>';


// The forms name no action, so they post back to the private address they came from.
// Step one: the email, worded as on 1NEON's sign-in
const emailStep = (problem = "", email = "") => '<p class="signin-lead">Sign in with your dev account.</p>' + notice(problem) +
  '<form class="stack" name="signin" method="post"><label class="field-label" for="email">Email address</label>' +
  `<input id="email" name="username" type="email" autocomplete="username webauthn" autocapitalize="none" spellcheck="false" required maxlength="128" value="${esc(email)}">` +
  '<button class="btn" type="submit">Continue</button></form><p class="next-hint">Sign in with a code sent to your email, or with a passkey.</p>';

// Step two, for an email with a passkey: signin.js asks the browser for it on the tap, then posts the
// signed answer. Cognito's options ride along, so the prompt opens with no wait after the tap
const chooseStep = (email, session, options) => `<p class="signin-lead">Signing in as <b>${esc(email)}</b></p>` +
  '<p class="notice" role="alert" data-passkey-problem hidden>The passkey didn\'t go through. Try again, or get a code.</p>' +
  `<form class="stack" name="passkey" method="post" data-options="${esc(options)}">` +
  `<input type="hidden" name="username" value="${esc(email)}"><input type="hidden" name="session" value="${esc(session)}"><input type="hidden" name="passkey">` +
  '<button class="btn" type="button" data-use-passkey>Use my passkey</button>' +
  '<button class="btn btn-ghost" type="submit" name="again" value="1">Email me a code</button></form>' +
  '<p class="alt"><a href="">Use a different email</a></p>';


// Step two: the code. The account rides along off screen, so a password manager knows whose code it is;
// Cognito's session string ties the code to the request that sent it
const codeStep = (email, session, problem = "") => `<p class="signin-lead">We sent a code to <b>${esc(email)}</b>.</p>` + notice(problem) +
  '<form class="stack" name="code" method="post">' +
  `<input class="account" type="text" name="username" autocomplete="username" value="${esc(email)}" readonly tabindex="-1" aria-hidden="true">` +
  `<input type="hidden" name="session" value="${esc(session)}">` +
  '<label class="sr" for="code">Code</label>' +
  '<input id="code" class="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="12" placeholder="code" required autofocus>' +
  '<button class="btn" type="submit">Sign in</button>' +
  '<button class="quiet" type="submit" name="again" value="1" formnovalidate>Send a new code</button></form>' +
  '<p class="alt"><a href="">Use a different email</a></p>';


// --- The handler, built from its dependencies so tests can supply fakes ---


/**
 * config: { clientId, issuer, group, linkParam, sessionParam }
 * keys(): resolves { link, session } (the two SSM SecureStrings)
 * idp(action, body): resolves the Cognito user pool API's JSON; rejects with its error name
 */
export function makeHandler({ config, keys, idp, now = () => Date.now() }) {
  // A device with a current cookie
  function signedIn(jar, k) {
    const [exp, mac] = (jar[GATE] || "").split(".");
    return Number(exp) > Math.floor(now() / 1000) && k.session.length >= 32 && same(mac || "", hmac(k.session, `${GATE}|${exp}`));
  }

  // A Cognito ID token for this client and pool, current, and in the group
  function member(c, t) {
    return c.iss === config.issuer && c.aud === config.clientId && c.token_use === "id" &&
      Number(c.exp) > t && Array.isArray(c["cognito:groups"]) && c["cognito:groups"].includes(config.group);
  }

  // The sign-in waiting on a code, so the email's link can finish it in this browser
  function pending(k, email, session) {
    const value = `${b64url(JSON.stringify([email, session]))}.${Math.floor(now() / 1000) + FIVE_MINUTES}`;
    return `${PENDING}=${value}.${hmac(k.session, `${PENDING}|${value}`)}; Max-Age=${FIVE_MINUTES}; Path=/__auth; HttpOnly; Secure; SameSite=Lax`;
  }

  function held(jar, k) {
    const [data, exp, mac] = (jar[PENDING] || "").split(".");
    if (!mac || k.session.length < 32 || !same(mac, hmac(k.session, `${PENDING}|${data}.${exp}`)) || Number(exp) <= Math.floor(now() / 1000)) return null;
    const [email, session] = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    return { email, session };
  }

  // The 30-day cookie, clearing the sign-in's own
  function admit(k, t, status = "302") {
    const until = t + THIRTY_DAYS;
    return redirect("/", [
      `${GATE}=${until}.${hmac(k.session, `${GATE}|${until}`)}; Max-Age=${THIRTY_DAYS}; Path=/; HttpOnly; Secure; SameSite=Lax`,
      `${PENDING}=; Max-Age=0; Path=/__auth; HttpOnly; Secure; SameSite=Lax`,
    ], status);
  }

  const first = (problem, email) => card(emailStep(problem, email));

  const BUSY = ["LimitExceededException", "TooManyRequestsException", "TooManyFailedAttemptsException"];
  const trouble = (e) => (BUSY.includes(e?.name) ? "Too many tries. Wait a few minutes." : "Sign-in didn't go through. Try again.");

  // Cognito's choice-based sign-in, as 1NEON runs it
  const initiate = (email, prefer) => idp("InitiateAuth", {
    ClientId: config.clientId,
    AuthFlow: "USER_AUTH",
    AuthParameters: { USERNAME: email, ...(prefer ? { PREFERRED_CHALLENGE: prefer } : {}) },
  });
  const respond = (email, challenge, session, answers) => idp("RespondToAuthChallenge", {
    ClientId: config.clientId,
    ChallengeName: challenge,
    Session: session,
    ChallengeResponses: { USERNAME: email, ...answers },
  });
  const pick = (email, session, method) => respond(email, "SELECT_CHALLENGE", session, { ANSWER: method });

  // The card waiting for the mailed code, once Cognito says it sent one
  function sent(k, email, r) {
    if (r.ChallengeName !== "EMAIL_OTP" || !r.Session) return first(trouble(), email);
    return card(codeStep(email, r.Session), pending(k, email, r.Session));
  }

  // Asks Cognito to mail a code. An account with other ways in is asked to pick the emailed one
  async function send(k, email) {
    try {
      let r = await initiate(email, "EMAIL_OTP");
      if (r.ChallengeName === "SELECT_CHALLENGE") r = await pick(email, r.Session, "EMAIL_OTP");
      return sent(k, email, r);
    } catch (e) {
      return first(trouble(e), email);
    }
  }

  // After the email: a passkey is offered only if Cognito holds one for it; otherwise the code goes at once
  async function begin(k, email) {
    try {
      let r = await initiate(email);
      if (r.ChallengeName === "SELECT_CHALLENGE") {
        if (!(r.AvailableChallenges || []).includes("WEB_AUTHN")) return sent(k, email, await pick(email, r.Session, "EMAIL_OTP"));
        r = await pick(email, r.Session, "WEB_AUTHN");
        const options = r.ChallengeParameters?.CREDENTIAL_REQUEST_OPTIONS;
        if (r.ChallengeName !== "WEB_AUTHN" || !r.Session || !options) return send(k, email);
        return card(chooseStep(email, r.Session, options));
      }
      return sent(k, email, r);
    } catch (e) {
      return first(trouble(e), email);
    }
  }

  // A finished challenge: a member gets the cookie, anyone else the 404. 303: home with a GET.
  // The token came straight from Cognito over TLS
  function enter(k, r) {
    let c;
    try { c = claims(r.AuthenticationResult.IdToken); } catch { return closed(); }
    const t = Math.floor(now() / 1000);
    return member(c, t) ? admit(k, t, "303") : closed();
  }

  // Answers a challenge; retry(e) answers a refusal
  async function check(k, email, session, challenge, answers, retry) {
    let r;
    try {
      r = await respond(email, challenge, session, answers);
    } catch (e) {
      return retry(e);
    }
    return enter(k, r);
  }

  /** The posted form, or null for one too long to have come from these pages */
  function posted(request) {
    const body = request.body || {};
    if (body.inputTruncated) return null;
    return new URLSearchParams(Buffer.from(body.data || "", body.encoding === "text" ? "utf8" : "base64").toString("utf8"));
  }

  const digits = (text) => String(text || "").replace(/\s/g, "");

  // The email's link: only the browser holding the signed cookie, which the key-gated form set
  async function fromLink(request, jar, k) {
    if (signedIn(jar, k)) return redirect("/", []);
    const h = held(jar, k);
    if (!h) return closed();
    if (request.method !== "POST") return card(linkStep());
    const code = digits(posted(request)?.get("code"));
    return check(k, h.email, h.session, "EMAIL_OTP", { EMAIL_OTP_CODE: code }, (e) => card(linkOver(BUSY.includes(e?.name) ? trouble(e) : "That link has expired or was already used.")));
  }

  // Step 1: only with the link key, on every request, so no other site can post here
  async function start(request, params, jar, k) {
    if (k.link.length < 32 || k.session.length < 32 || !same(params.get("k") || "", k.link)) return closed();
    if (request.method !== "POST") return signedIn(jar, k) ? redirect("/", []) : first();
    const form = posted(request);
    if (!form) return closed();
    const email = (form.get("username") || "").trim().slice(0, 128);
    if (!email) return first();
    const session = form.get("session") || "";
    if (form.get("again")) return send(k, email);
    if (!session) return begin(k, email);
    const passkey = form.get("passkey");
    if (passkey) {
      return check(k, email, session, "WEB_AUTHN", { CREDENTIAL: passkey }, (e) =>
        first(BUSY.includes(e?.name) ? trouble(e) : "The passkey didn't go through. Continue to try again.", email));
    }
    return check(k, email, session, "EMAIL_OTP", { EMAIL_OTP_CODE: digits(form.get("code")) }, (e) => {
      if (e?.name === "CodeMismatchException") return card(codeStep(email, session, "That code didn't match. Check it and try again."), pending(k, email, session));
      return first(BUSY.includes(e?.name) ? trouble(e) : "That code has expired. Continue to get a new one.", email);
    });
  }


  return async function handler(event) {
    const request = event.Records[0].cf.request;
    const params = new URLSearchParams(request.querystring || "");
    let k;
    try { k = await keys(); } catch { return closed(); }
    if (request.uri === "/__signin") return start(request, params, cookies(request), k);
    // The email's link; a signed-in device just goes home
    if (request.uri === "/__auth") return fromLink(request, cookies(request), k);
    return closed();
  };
}


// --- The deployed handler: config from Terraform, keys from SSM (us-east-1), the token endpoint by fetch ---


let config;
let cached = { at: 0, value: null };
let live;

/** The two keys, fetched at most once a minute per edge location */
async function ssmKeys() {
  if (cached.value && Date.now() - cached.at < KEY_CACHE_MS) return cached.value;
  const { SSMClient, GetParametersCommand } = await import("@aws-sdk/client-ssm");
  const ssm = new SSMClient({ region: "us-east-1" });
  const out = await ssm.send(new GetParametersCommand({ Names: [config.linkParam, config.sessionParam], WithDecryption: true }));
  const get = (name) => (out.Parameters || []).find((p) => p.Name === name)?.Value || "";
  cached = { at: Date.now(), value: { link: get(config.linkParam), session: get(config.sessionParam) } };
  return cached.value;
}

/** One unsigned Cognito user pool API call (the ones a public app client makes), within the function's time limit */
async function cognito(action, body) {
  const r = await fetch("https://cognito-idp.us-east-1.amazonaws.com/", {
    method: "POST",
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AWSCognitoIdentityProviderService.${action}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  const out = await r.json();
  if (!r.ok) throw Object.assign(new Error(`cognito ${r.status}`), { name: String(out.__type || "").split("#").pop() });
  return out;
}

export async function handler(event) {
  if (!live) {
    config = JSON.parse(readFileSync(new URL("./config.json", import.meta.url), "utf8"));
    live = makeHandler({ config, keys: ssmKeys, idp: cognito });
  }
  return live(event);
}
