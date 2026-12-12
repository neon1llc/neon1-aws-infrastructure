// site/functions/test/routers.test.mjs - Semantic fixtures for the two CloudFront Functions, run with
// node --test. The functions are plain ES5 scripts, so each is loaded into its own context and its
// handler called with CloudFront-shaped events. Runtime-specific checks stay with CloudFront itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// What the fake key value store answers for "release": a value, or an Error to throw like a failed read
const store = { release: "0123456789ab" };

/** The file's handler, loaded the way CloudFront runs a function: a script with a global handler.
 * The runtime's `import cf from 'cloudfront'` is replaced by a fake whose store reads `store` */
function load(name) {
  const cf = { kvs: () => ({ get: async (key) => { const v = store[key]; if (v instanceof Error) throw v; if (v === undefined) throw new Error("not found"); return v; } }) };
  const ctx = { cf };
  const code = readFileSync(new URL(`../${name}`, import.meta.url), "utf8").replace(/^import cf from 'cloudfront';$/m, "");
  vm.runInNewContext(code, ctx);
  return ctx.handler;
}

/** A viewer request for a path, host, and query (CloudFront's querystring shape) */
function event(uri, { host = "neon1.tech", qs = {} } = {}) {
  return { request: { uri, headers: { host: { value: host } }, querystring: qs } };
}

const portal = load("portal-router.js");
const site = load("site-router.js");

test("the bare portal path keeps its query when it redirects", async () => {
  const r = (await portal(event("/1NEON", { qs: { email: { value: "a%40b.example" }, next: { value: "" } } })));
  assert.equal(r.statusCode, 301);
  assert.equal(r.headers.location.value, "/1NEON/?email=a%40b.example&next");
  assert.equal((await portal(event("/1NEON"))).headers.location.value, "/1NEON/");
});

test("repeated query keys survive the www redirect", async () => {
  const r = (await portal(event("/1NEON/me", { host: "www.neon1.tech", qs: { a: { value: "1", multiValue: [{ value: "1" }, { value: "2" }] } } })));
  assert.equal(r.headers.location.value, "https://neon1.tech/1NEON/me?a=1&a=2");
});

test("app routes get the shell, files pass through, encoded names stay intact", async () => {
  assert.equal((await portal(event("/1NEON/o/acme/workspace"))).uri, "/1NEON/index.html");
  assert.equal((await portal(event("/1NEON/"))).uri, "/1NEON/index.html");
  assert.equal((await portal(event("/1NEON/assets/app-1a2b.js"))).uri, "/1NEON/assets/app-1a2b.js");
  assert.equal((await portal(event("/1NEON/assets/a%20b.png"))).uri, "/1NEON/assets/a%20b.png");
});

test("paths that only start with the letters 1NEON are not the portal", async () => {
  for (const uri of ["/1NEONx", "/1NEON.html", "/1NEONS/a"]) {
    const r = (await portal(event(uri)));
    assert.equal(r.statusCode, 404, uri);
    assert.equal(r.headers["cache-control"].value, "no-store");
    assert.equal(r.body.data, (await site(event("/nope"))).body.data);
  }
});

test("the site router keeps its home page, files, www redirect, and not-found page", async () => {
  assert.equal((await site(event("/"))).uri, "/releases/0123456789ab/index.html");
  assert.equal((await site(event("/shared/neon1.css"))).uri, "/releases/0123456789ab/shared/neon1.css");
  assert.equal((await site(event("/about", { host: "www.neon1.tech", qs: { x: { value: "1" } } }))).headers.location.value, "https://neon1.tech/about?x=1");
  assert.equal((await site(event("/nope"))).statusCode, 404);
});

test("/faqs, with or without its slash, redirects to the questions in the knowledge center", async () => {
  for (const uri of ["/faqs", "/faqs/"]) {
    const r = (await site(event(uri)));
    assert.equal(r.statusCode, 301);
    assert.equal(r.headers.location.value, "/knowledge/faq/working-with-neon1/");
  }
});

test("knowledge center folders serve their index page, and gain a slash when they lack one", async () => {
  assert.equal((await site(event("/knowledge/"))).uri, "/releases/0123456789ab/knowledge/index.html");
  assert.equal((await site(event("/knowledge/forms/intake/"))).uri, "/releases/0123456789ab/knowledge/forms/intake/index.html");
  assert.equal((await site(event("/knowledge/forms/intake/neon1-intake.pdf"))).uri, "/releases/0123456789ab/knowledge/forms/intake/neon1-intake.pdf");
  const bare = (await site(event("/knowledge", { qs: { q: { value: "backup" } } })));
  assert.equal(bare.statusCode, 301);
  assert.equal(bare.headers.location.value, "/knowledge/?q=backup");
  assert.equal((await site(event("/knowledge/forms/intake"))).headers.location.value, "/knowledge/forms/intake/");
  assert.equal((await site(event("/knowledgebase"))).statusCode, 404);
  // A shelf's folder has no page of its own: it goes to that shelf on the front page
  const shelf = await site(event("/knowledge/faq/"));
  assert.equal(shelf.statusCode, 301);
  assert.equal(shelf.headers.location.value, "/knowledge/#faq");
  // The old releases address goes to the releases page, not a #releases shelf that doesn't exist
  const releases = await site(event("/knowledge/releases/"));
  assert.equal(releases.statusCode, 301);
  assert.equal(releases.headers.location.value, "/knowledge/company/releases/");
  assert.equal((await site(event("/knowledge/faq"))).headers.location.value, "/knowledge/faq/");
  assert.equal((await site(event("/knowledge/x/", { host: "www.neon1.tech" }))).headers.location.value, "https://neon1.tech/knowledge/x/");
});

test("the report-a-bug page serves its index page, keeps the query, and has no other paths", async () => {
  assert.equal((await site(event("/report-bug/"))).uri, "/releases/0123456789ab/report-bug/index.html");
  assert.equal((await site(event("/report-bug"))).headers.location.value, "/report-bug/");
  assert.equal((await site(event("/report-bug", { qs: { from: { value: "neo" } } }))).headers.location.value, "/report-bug/?from=neo");
  assert.equal((await site(event("/report-bug/other/"))).statusCode, 404);
});

test("the feedback page follows the report-a-bug page's rule", async () => {
  assert.equal((await site(event("/feedback/"))).uri, "/releases/0123456789ab/feedback/index.html");
  assert.equal((await site(event("/feedback"))).headers.location.value, "/feedback/");
  assert.equal((await site(event("/feedback", { qs: { from: { value: "neo" } } }))).headers.location.value, "/feedback/?from=neo");
  assert.equal((await site(event("/feedback/other/"))).statusCode, 404);
});

test("blog folders serve their index page, and gain a slash when they lack one", async () => {
  assert.equal((await site(event("/blog/"))).uri, "/releases/0123456789ab/blog/index.html");
  assert.equal((await site(event("/blog/some-post/"))).uri, "/releases/0123456789ab/blog/some-post/index.html");
  assert.equal((await site(event("/blog/feed.xml"))).uri, "/releases/0123456789ab/blog/feed.xml");
  assert.equal((await site(event("/blog"))).headers.location.value, "/blog/");
  assert.equal((await site(event("/blog/some-post"))).headers.location.value, "/blog/some-post/");
  assert.equal((await site(event("/blogs"))).statusCode, 404);
});

test("mta-sts serves only its policy file and sends everything else to the apex", async () => {
  assert.equal((await site(event("/.well-known/mta-sts.txt", { host: "mta-sts.neon1.tech" }))).uri, "/.well-known/mta-sts.txt");
  assert.equal((await site(event("/", { host: "mta-sts.neon1.tech" }))).headers.location.value, "https://neon1.tech/");
  assert.equal((await site(event("/.well-known/security.txt", { host: "mta-sts.neon1.tech" }))).headers.location.value, "https://neon1.tech/.well-known/security.txt");
  assert.equal((await portal(event("/1NEON/me", { host: "mta-sts.neon1.tech" }))).headers.location.value, "https://neon1.tech/1NEON/me");
});


test("pages and files come from the live release; fonts, media, and .well-known stay shared", async () => {
  assert.equal((await site(event("/js/views.js"))).uri, "/releases/0123456789ab/js/views.js");
  assert.equal((await site(event("/fonts/a.woff2"))).uri, "/fonts/a.woff2");
  assert.equal((await site(event("/media/room.glb"))).uri, "/media/room.glb");
  assert.equal((await site(event("/.well-known/security.txt"))).uri, "/.well-known/security.txt");
});

test("without a valid release the bucket's top level serves, as before releases", async () => {
  for (const value of [undefined, new Error("store unavailable"), "../../etc", "0123456789AB"]) {
    store.release = value;
    assert.equal((await site(event("/"))).uri, "/", String(value));
    assert.equal((await site(event("/knowledge/"))).uri, "/knowledge/index.html", String(value));
  }
  store.release = "0123456789ab";
});


// --- dev.neon1.tech: dev-router.js, the gate in front of both routers ---

import crypto from "node:crypto";

const devStore = { session: "k".repeat(40), release: "aaaaaaaaaaaa", "branch:feat-x": "bbbbbbbbbbbb" };

/** dev-router.js with its own fake store and Node's crypto standing in for CloudFront's */
function loadDev() {
  const cf = { kvs: () => ({ get: async (key) => { const v = devStore[key]; if (v === undefined) throw new Error("not found"); return v; } }) };
  const ctx = { cf, crypto };
  const code = readFileSync(new URL("../dev-router.js", import.meta.url), "utf8").replace(/^import .*$/gm, "");
  vm.runInNewContext(code, ctx);
  return ctx.handler;
}
const dev = loadDev();

/** A dev request with cookies (name -> value) */
function devEvent(uri, { cookies = {}, qs = {} } = {}) {
  const c = {};
  for (const [k, v] of Object.entries(cookies)) c[k] = { value: v };
  return { request: { uri, headers: { host: { value: "dev.neon1.tech" } }, querystring: qs, cookies: c } };
}

/** The cookie dev-auth.mjs sets after a sign-in, signed with the store's session key */
async function signIn() {
  const exp = Math.floor(Date.now() / 1000) + 2592000;
  return exp + "." + crypto.createHmac("sha256", devStore.session).update("n1dev|" + exp).digest("hex");
}

test("dev: nothing is served without the cookie, and a wrong key or forged cookie stays closed", async () => {
  for (const uri of ["/", "/knowledge/", "/1NEON/", "/1NEON/api/me", "/chat/api/x", "/robots.txt"]) {
    assert.equal((await dev(devEvent(uri))).statusCode, 404, uri);
  }
  // Sign-in runs on its own function; reaching this one with any link key is still a 404
  assert.equal((await dev(devEvent("/__signin", { qs: { k: { value: devStore.session } } }))).statusCode, 404);
  const future = Math.floor(Date.now() / 1000) + 1000;
  assert.equal((await dev(devEvent("/", { cookies: { n1dev: `${future}.deadbeef` } }))).statusCode, 404);
});

test("dev: a stranger gets neon1.tech's not-found page, and only the files it loads", async () => {
  const page = (await site(event("/nope"))).body.data;
  for (const uri of ["/", "/blog/", "/1NEON/", "/1NEON/api/me", "/__preview"]) assert.equal((await dev(devEvent(uri))).body.data, page, uri);
  for (const uri of ["/shared/neon1.css", "/shared/not-found.css", "/shared/not-found.js", "/shared/rain.js"]) assert.equal((await dev(devEvent(uri))).uri, "/releases/aaaaaaaaaaaa" + uri, uri);
  assert.equal((await dev(devEvent("/fonts/figtree-latin-wght-normal.woff2"))).uri, "/fonts/figtree-latin-wght-normal.woff2");
  for (const uri of ["/shared/site.js", "/shared/neon1.css.map", "/fonts/../index.html", "/css/site.css", "/index.html"]) assert.equal((await dev(devEvent(uri))).statusCode, 404, uri);
});

test("dev: a signed-in device reaches the site, the portal, and the APIs", async () => {
  const n1dev = await signIn();
  assert.equal((await dev(devEvent("/", { cookies: { n1dev } }))).uri, "/releases/aaaaaaaaaaaa/index.html");
  assert.equal((await dev(devEvent("/blog/", { cookies: { n1dev } }))).uri, "/releases/aaaaaaaaaaaa/blog/index.html");
  assert.equal((await dev(devEvent("/1NEON/o/acme", { cookies: { n1dev } }))).uri, "/1NEON/index.html");
  assert.equal((await dev(devEvent("/1NEON/api/me", { cookies: { n1dev } }))).uri, "/1NEON/api/me");
  assert.equal((await dev(devEvent("/chat/api/x", { cookies: { n1dev } }))).uri, "/chat/api/x");
});

test("dev: an expired cookie, a changed key, or no key at all closes the gate", async () => {
  const n1dev = await signIn();
  const past = Math.floor(Date.now() / 1000) - 10;
  const expired = past + "." + crypto.createHmac("sha256", devStore.session).update("n1dev|" + past).digest("hex");
  assert.equal((await dev(devEvent("/", { cookies: { n1dev: expired } }))).statusCode, 404);
  const old = devStore.session;
  devStore.session = "z".repeat(40);
  assert.equal((await dev(devEvent("/", { cookies: { n1dev } }))).statusCode, 404);
  devStore.session = "short";
  const weak = Math.floor(Date.now() / 1000) + 100;
  const short = weak + "." + crypto.createHmac("sha256", "short").update("n1dev|" + weak).digest("hex");
  assert.equal((await dev(devEvent("/", { cookies: { n1dev: short } }))).statusCode, 404);
  devStore.session = old;
});

test("dev: a branch preview cookie picks that branch's release, and falls back to dev's", async () => {
  const n1dev = await signIn();
  const pick = await dev(devEvent("/__preview", { cookies: { n1dev }, qs: { b: { value: "feat-x" } } }));
  assert.equal(pick.cookies.n1preview.value, "feat-x");
  assert.equal((await dev(devEvent("/", { cookies: { n1dev, n1preview: "feat-x" } }))).uri, "/releases/bbbbbbbbbbbb/index.html");
  assert.equal((await dev(devEvent("/", { cookies: { n1dev, n1preview: "gone" } }))).uri, "/releases/aaaaaaaaaaaa/index.html");
  assert.equal((await dev(devEvent("/", { cookies: { n1dev, n1preview: "../x" } }))).uri, "/releases/aaaaaaaaaaaa/index.html");
  const back = await dev(devEvent("/__preview", { cookies: { n1dev } }));
  assert.match(back.cookies.n1preview.attributes, /Max-Age=0/);
  const out = await dev(devEvent("/__signout", { cookies: { n1dev } }));
  assert.match(out.cookies.n1dev.attributes, /Max-Age=0/);
});

test("site router: documents that moved to the Engagement shelf redirect, page and PDF", async () => {
  const to = async (uri) => { const r = await site(event(uri)); return r.headers.location.value; };
  assert.equal(await to("/knowledge/company/contact/"), "/knowledge/engagement/contact/");
  assert.equal(await to("/knowledge/company/pricing"), "/knowledge/engagement/pricing/");
  assert.equal(await to("/knowledge/company/process/neon1-process.pdf"), "/knowledge/engagement/process/neon1-process.pdf");
  assert.equal(await to("/knowledge/services/services/"), "/knowledge/engagement/services/");
  assert.equal(await to("/knowledge/policies/service-agreement/"), "/knowledge/engagement/service-agreement/");
  assert.equal(await to("/knowledge/services/"), "/knowledge/#engagement");
});


// --- catchall.js: every name no other distribution claims ---


/** A function file loaded with its own fake store (key -> value) */
function loadWith(name, keys) {
  const cf = { kvs: () => ({ get: async (key) => { const v = keys[key]; if (v === undefined) throw new Error("not found"); return v; } }) };
  const ctx = { cf };
  vm.runInNewContext(readFileSync(new URL(`../${name}`, import.meta.url), "utf8").replace(/^import .*$/gm, ""), ctx);
  return ctx.handler;
}

test("catchall: any address is the site's not-found page, and only the files it loads pass", async () => {
  const catchall = loadWith("catchall.js", {});
  const page = (await site(event("/nope"))).body.data;
  for (const uri of ["/", "/1NEON/api/me", "/index.html", "/.env", "/shared/site.js"]) {
    const r = await catchall(event(uri, { host: "test.neon1.tech" }));
    assert.equal(r.statusCode, 404, uri);
    assert.equal(r.body.data, page, uri);
  }
  assert.equal((await catchall(event("/shared/not-found.css", { host: "test.neon1.tech" }))).uri, "/shared/not-found.css");
});


// --- The standby switch: the "standby" key in each store ---

const SCREEN = "https://standby.neon1.tech/0.02114327026183836867574769946219965694743118463914";

test("standby off: the standby host has nothing, not the screen, its files, or a redirect", async () => {
  for (const keys of [{}, { standby: "off" }, { standby: new Error("down") }]) {
    const s = loadWith("site-router.js", { release: "0123456789ab", ...keys });
    for (const uri of ["/0.02114327026183836867574769946219965694743118463914", "/standby/standby.css", "/standby/hall.webp", "/standby/_", "/favicon.ico", "/", "/knowledge/", "/nope"]) {
      const r = await s(event(uri, { host: "standby.neon1.tech" }));
      assert.equal(r.statusCode, 404, uri);
      assert.equal(r.headers["cache-control"].value, "no-store");
    }
  }
});

test("standby on: the screen and its files serve from the release on the standby host, other paths go to the screen", async () => {
  const on = loadWith("site-router.js", { release: "0123456789ab", standby: "on" });
  const at = (uri) => on(event(uri, { host: "standby.neon1.tech" }));
  assert.equal((await at("/0.02114327026183836867574769946219965694743118463914")).uri, "/releases/0123456789ab/standby/index.html");
  assert.equal((await at("/0.02114327026183836867574769946219965694743118463914/")).uri, "/releases/0123456789ab/standby/index.html");
  assert.equal((await at("/standby/standby.css")).uri, "/releases/0123456789ab/standby/standby.css");
  for (const uri of ["/", "/1NEON/", "/knowledge/", "/nope"]) assert.equal((await at(uri)).headers.location.value, SCREEN, uri);
  assert.equal((await at("/standby/_")).uri, "/releases/0123456789ab/standby/_");
  // The apex has no such screen, and none of its files
  assert.equal((await site(event("/standby/_"))).statusCode, 404);
  assert.equal((await site(event("/standby/standby.css"))).statusCode, 404);
  assert.equal((await site(event("/0.02114327026183836867574769946219965694743118463914"))).uri, "/releases/0123456789ab/0.02114327026183836867574769946219965694743118463914");
});

test("standby on: every host and path goes to the screen, except .well-known and the mta-sts policy", async () => {
  for (const [v, page] of [["on", "/0.02114327026183836867574769946219965694743118463914"]]) {
    const s = loadWith("site-router.js", { release: "0123456789ab", standby: v });
    for (const [uri, host] of [["/", "neon1.tech"], ["/knowledge/x/", "neon1.tech"], ["/a.png", "neon1.tech"], ["/", "www.neon1.tech"], ["/x", "mta-sts.neon1.tech"], ["/.well-known/x", "www.neon1.tech"]]) {
      const r = await s(event(uri, { host }));
      assert.equal(r.statusCode, 302, `${v} ${host}${uri}`);
      assert.equal(r.headers.location.value, "https://standby.neon1.tech" + page);
      assert.equal(r.headers["cache-control"].value, "no-store");
    }
    assert.equal((await s(event("/.well-known/security.txt"))).uri, "/.well-known/security.txt");
    assert.equal((await s(event("/.well-known/mta-sts.txt", { host: "mta-sts.neon1.tech" }))).uri, "/.well-known/mta-sts.txt");
    // The screens themselves keep serving
    assert.equal((await s(event(page, { host: "standby.neon1.tech" }))).uri.startsWith("/releases/"), true);
    // The portal, the unclaimed names, and the APIs follow
    const p = loadWith("portal-router.js", { standby: v });
    assert.equal((await p(event("/1NEON/me"))).headers.location.value, "https://standby.neon1.tech" + page);
    const c = loadWith("catchall.js", { standby: v });
    assert.equal((await c(event("/x", { host: "admin.neon1.tech" }))).headers.location.value, "https://standby.neon1.tech" + page);
    const g = loadWith("standby-guard.js", { standby: v });
    assert.equal((await g(event("/1NEON/api/me"))).statusCode, 503);
  }
});

test("standby off: no key, an unknown value, or a failed read changes nothing", async () => {
  for (const keys of [{}, { standby: "off" }, { standby: "" }, { standby: "ON" }, { standby: new Error("down") }]) {
    const k = { release: "0123456789ab", ...keys };
    for (const [file, e, expect] of [
      ["site-router.js", event("/"), (r) => r.uri === "/releases/0123456789ab/index.html"],
      ["portal-router.js", event("/1NEON/me"), (r) => r.uri === "/1NEON/index.html"],
      ["catchall.js", event("/x", { host: "t.neon1.tech" }), (r) => r.statusCode === 404],
      ["standby-guard.js", event("/1NEON/api/me"), (r) => r.uri === "/1NEON/api/me"],
    ]) assert.ok(expect(await loadWith(file, k)(e)), `${file} ${JSON.stringify(keys)}`);
  }
});

test("standby: the switch block is the same in the site router, the portal router, and the catchall", () => {
  const block = (f) => /\/\/ The standby switch:[\s\S]*?\n\/\/ A temporary redirect[\s\S]*?\n}\n/.exec(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"))?.[0];
  assert.ok(block("site-router.js"));
  assert.equal(block("portal-router.js"), block("site-router.js"));
  assert.equal(block("catchall.js"), block("site-router.js"));
});

test("standby on dev: standby-dev serves the screen itself behind the gate, and the dev host has no standby", async () => {
  const cookie = await signIn();
  const num = "/0.02114327026183836867574769946219965694743118463914";
  const ev = (uri, host, cookies = {}) => ({ request: { uri, headers: { host: { value: host } }, querystring: {}, cookies: Object.fromEntries(Object.entries(cookies).map(([k, v]) => [k, { value: v }])) } });
  // Without the cookie: sent to dev to be recognized, never served
  assert.equal((await dev(ev(num, "standby-dev.neon1.tech"))).statusCode, 302);
  // Signed in: the screen, its files, and any other path goes to it on the same host
  assert.equal((await dev(ev(num, "standby-dev.neon1.tech", { n1dev: cookie }))).uri, "/releases/aaaaaaaaaaaa/standby/index.html");
  assert.equal((await dev(ev("/standby/_", "standby-dev.neon1.tech", { n1dev: cookie }))).uri, "/releases/aaaaaaaaaaaa/standby/_");
  assert.equal((await dev(ev("/knowledge/", "standby-dev.neon1.tech", { n1dev: cookie }))).headers.location.value, "https://standby-dev.neon1.tech" + num);
  // The dev host is just the site: no redirect, and a switch in its store changes nothing
  assert.equal((await dev(devEvent("/", { cookies: { n1dev: cookie } }))).uri, "/releases/aaaaaaaaaaaa/index.html");
  assert.notEqual((await dev(devEvent(num, { cookies: { n1dev: cookie } }))).uri, "/releases/aaaaaaaaaaaa/standby/index.html");
  devStore.standby = "on";
  try {
    assert.equal((await dev(devEvent("/knowledge/", { cookies: { n1dev: cookie } }))).uri.indexOf("/releases/aaaaaaaaaaaa/knowledge/"), 0);
  } finally { delete devStore.standby; }
});


test("standby-dev: a dev sign-in carries over with a one-minute pass, and nothing else gets in", async () => {
  const cookie = await signIn();
  const ev = (uri, host, cookies = {}, qs = {}) => ({ request: { uri, headers: { host: { value: host } }, querystring: Object.fromEntries(Object.entries(qs).map(([k, v]) => [k, { value: v }])), cookies: Object.fromEntries(Object.entries(cookies).map(([k, v]) => [k, { value: v }])) } });
  // No cookie on standby-dev: off to dev, which stays closed to the signed out
  assert.equal((await dev(ev("/anything", "standby-dev.neon1.tech"))).headers.location.value, "https://dev.neon1.tech/__standby");
  assert.equal((await dev(ev("/__standby", "dev.neon1.tech"))).statusCode, 404);
  // Signed in on dev: back with a pass, which sets the same-expiry cookie and lands on the screen's host
  const back = (await dev(ev("/__standby", "dev.neon1.tech", { n1dev: cookie }))).headers.location.value;
  assert.match(back, /^https:\/\/standby-dev\.neon1\.tech\/__in\?t=\d+\.\d+\.[0-9a-f]{64}$/);
  const r = await dev(ev("/__in", "standby-dev.neon1.tech", {}, { t: back.split("t=")[1] }));
  assert.equal(r.statusCode, 302);
  assert.equal(r.headers.location.value, "/");
  assert.equal(r.cookies.n1dev.value, cookie);
  assert.match(r.cookies.n1dev.attributes, /HttpOnly; Secure/);
  // A forged, altered, or expired pass is not found
  const [u, e, sig] = back.split("t=")[1].split(".");
  for (const bad of ["", "x", `${u}.${Number(e) + 1}.${sig}`, `1.${e}.${sig}`, `${u}.${e}.${"0".repeat(64)}`]) {
    assert.equal((await dev(ev("/__in", "standby-dev.neon1.tech", {}, { t: bad }))).statusCode, 404, bad);
  }
});


test("the functions never put await inside a call's arguments, which CloudFront Functions reject", () => {
  for (const f of ["site-router.js", "portal-router.js", "catchall.js", "standby-guard.js", "dev-gate.js", "dev-router.js"]) {
    assert.doesNotMatch(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"), /\(\s*await /, f);
  }
});


// CloudFront has no global `cf`: a function that reads the store must import it, or every request it
// handles fails. The fake above hides a missing import, so the files are read as text here
test("every function that reads the store imports cloudfront", () => {
  for (const name of ["site-router", "portal-router", "catchall", "standby-guard", "dev-router"]) {
    const code = readFileSync(new URL(`../${name}.js`, import.meta.url), "utf8");
    if (/\bcf\.kvs\(/.test(code)) assert.match(code, /^import cf from 'cloudfront';$/m, `${name}.js uses cf without importing it`);
  }
});
