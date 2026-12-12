// site/functions/site-router.js - CloudFront Function for the site: www redirects to the apex,
// mta-sts serves only its policy file, the home page and real files pass through, and any other
// path gets a not-found page with a 404. Pages, scripts, and styles are served from the live
// release's folder, named in the key value store, so a deploy switches every file at once.

import cf from 'cloudfront';


// The not-found page: its design and rain come from the site's shared files
var NOT_FOUND = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>neon1 · not found</title><meta name="robots" content="noindex">' +
  '<link rel="stylesheet" href="/shared/neon1.css"><link rel="stylesheet" href="/shared/not-found.css">' +
  '</head><body><canvas id="rain" aria-hidden="true"></canvas><canvas id="lens" aria-hidden="true"></canvas>' +
  '<main class="nf glass glass-pane"><h1 class="glitch" data-text="404">404</h1>' +
  '<p>There\'s nothing at this address.</p><a href="https://neon1.tech/">Back to neon1.tech</a></main>' +
  '<script type="module" src="/shared/not-found.js"></script></body></html>';


// The request's query string, as it arrived, with its leading "?" (or nothing)
function query(request) {
  var qs = request.querystring, parts = [];
  for (var k in qs) {
    var vals = qs[k].multiValue ? qs[k].multiValue : [qs[k]];
    for (var i = 0; i < vals.length; i++) parts.push(vals[i].value === "" ? k : k + "=" + vals[i].value);
  }
  return parts.length ? "?" + parts.join("&") : "";
}

// The live release: the store's "release" key names a folder under releases/ in the bucket
var kvs = cf.kvs();
var RELEASE = /^[0-9a-f]{12}$/;
// The key naming that folder. Always "release" here; dev.neon1.tech's router (dev-gate.js) points it
// at a branch preview's key for one request
var RELEASE_KEY = "release";

// Shared at the bucket's top, not per release: fonts and media never change at a path (neon1-site's
// manifest check), and .well-known is read by mail servers and scanners
function shared(uri) {
  return uri.indexOf("/fonts/") === 0 || uri.indexOf("/media/") === 0 || uri.indexOf("/.well-known/") === 0;
}

// The release folder's copy of a page or file. Without a valid release (none set yet, or the store
// can't answer) the bucket's top level serves it, as it did before releases
async function inRelease(request) {
  if (shared(request.uri)) return request;
  var id = "";
  try { id = await kvs.get(RELEASE_KEY); } catch (e) { id = ""; }
  if (!RELEASE.test(id)) return request;
  request.uri = "/releases/" + id + (request.uri === "/" ? "/index.html" : request.uri);
  return request;
}

function redirect(location) {
  return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: location } } };
}

// The same path and query on the apex, so www links and bookmarks land on the one canonical host
function toApex(request) {
  return redirect("https://neon1.tech" + request.uri + query(request));
}


// The standby switch: the "standby" key in the release store names the one screen every address goes to.
// "on" is the logo alone, at /0.02114327026183836867574769946219965694743118463914; no key, or any other value, is off. A new reason (say
// /maintenance) is a line here and in standbyFile, a page under standby/, and its name as the key's value.
// site-router.js, portal-router.js, and catchall.js carry this same block, and a test checks they match
function standbyPage(v) {
  if (v === "on") return "/0.02114327026183836867574769946219965694743118463914";
  return "";
}


// The screen to show now, or "" when standby is off or the store can't answer
async function standbyNow() {
  try { var v = await kvs.get("standby"); return standbyPage(v); } catch (e) { return ""; }
}


// The host that serves the screen: standby.neon1.tech, or standby-dev.neon1.tech behind the dev sign-in
function standbyHost(host) {
  return host === "standby-dev.neon1.tech" ? host : "standby.neon1.tech";
}


// A temporary redirect to a screen, never cached
function toStandby(host, page) {
  return { statusCode: 302, statusDescription: "Found", headers: { location: { value: "https://" + standbyHost(host) + page }, "cache-control": { value: "no-store" } } };
}


// What the screens load, and what answers on any host while standby is on: .well-known is read by mail servers and scanners
var STANDBY_FILES = /^\/(standby\/[a-z0-9._-]+|favicon[a-z0-9.-]*)$/;


// The screen's file in the release for an address (with or without a final slash), or ""
function standbyFile(uri) {
  var p = uri.length > 1 && uri.charAt(uri.length - 1) === "/" ? uri.slice(0, -1) : uri;
  if (p === "/0.02114327026183836867574769946219965694743118463914") return "/standby/index.html";
  return "";
}


// standby switch first; www (and mta-sts, beyond its policy) goes to the apex; "/" and anything with a file extension go to S3; /faqs redirects; knowledge and blog folders and the report-a-bug page serve their pages; every other path is not found
async function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var host = request.headers.host ? request.headers.host.value : "";
  // The screen lives on standby.neon1.tech while the switch is on (and always on standby-dev.neon1.tech, behind the dev sign-in): it and its files serve; anything else there goes to it
  if (host === standbyHost(host)) {
    // standby.neon1.tech has nothing while the switch is off; standby-dev always has the default screen
    var now = "/0.02114327026183836867574769946219965694743118463914";
    if (host === "standby.neon1.tech") now = await standbyNow();
    if (!now) return notFound();
    var screen = standbyFile(uri);
    if (screen) { request.uri = screen; return inRelease(request); }
    if (STANDBY_FILES.test(uri)) return inRelease(request);
    return toStandby(host, now);
  }
  // Standby on: every other host and path goes to the screen, except what mail servers and scanners read; dev has no switch
  var page = host === "dev.neon1.tech" ? "" : await standbyNow();
  if (page && !(uri.indexOf("/.well-known/") === 0 && host !== "www.neon1.tech")) return toStandby(host, page);
  if (host === "www.neon1.tech") return toApex(request);
  // mta-sts.neon1.tech exists only for mail servers fetching the MTA-STS policy (RFC 8461)
  if (host === "mta-sts.neon1.tech") return uri === "/.well-known/mta-sts.txt" ? request : toApex(request);
  // Seven knowledge center documents moved to the Engagement shelf (site v0.79): an old page or PDF address, with or without its
  // final slash, goes to the new one. A trailing file name (neon1-contact.pdf) is kept, since the short names did not change
  var moved = /^\/knowledge\/(company\/(capabilities|contact|pricing|process|publishing-client-work)|services\/services|policies\/service-agreement)(\/.*)?$/.exec(uri);
  if (moved) return redirect("/knowledge/engagement/" + moved[1].split("/").pop() + (moved[3] || "/") + query(request));
  // The screen's own files belong to the standby host: here they are not found
  if (uri === "/" || (uri.lastIndexOf(".") > uri.lastIndexOf("/") && uri.indexOf("/standby/") !== 0)) return inRelease(request);
  // neon1.tech/faqs, like neon1.tech/1NEON/faqs: the full questions live in the knowledge center
  if (uri === "/faqs" || uri === "/faqs/") return redirect("/knowledge/faq/working-with-neon1/");
  // The report-a-bug page is one folder page, /report-bug/ (neon1-site's scripts/report-bug.mjs): the same rule, without the folder's other paths
  // /feedback (scripts/feedback.mjs) is its sibling and follows the same rule
  if (uri === "/report-bug" || uri === "/report-bug/" || uri === "/feedback" || uri === "/feedback/") {
    if (uri.charAt(uri.length - 1) !== "/") return redirect(uri + "/" + query(request));
    request.uri = uri + "index.html";
    return inRelease(request);
  }
  // The knowledge center and the blog (written by neon1-site's scripts/knowledge.mjs and scripts/blog.mjs) are
  // folders of index.html pages: a folder path serves its index.html, and the same path without its final slash gets one
  if (uri === "/knowledge" || uri.indexOf("/knowledge/") === 0 || uri === "/blog" || uri.indexOf("/blog/") === 0) {
    if (uri.charAt(uri.length - 1) !== "/") return redirect(uri + "/" + query(request));
    // A shelf's own folder (/knowledge/faq/, a link trimmed back by hand) has no page: its shelf
    // on the knowledge center's front page is the same list, so go there rather than to a bare 404
    // The releases page moved to /knowledge/company/releases/ (site v0.73.1): an old link goes to the page, not the shelf
    if (uri === "/knowledge/releases/") return redirect("/knowledge/company/releases/");
    var shelf = /^\/knowledge\/([a-z0-9-]+)\/$/.exec(uri);
    if (shelf) return redirect("/knowledge/#" + (shelf[1] === "services" ? "engagement" : shelf[1]));
    request.uri = uri + "index.html";
    return inRelease(request);
  }
  return notFound();
}


// The site's not-found page, never cached
function notFound() {
  return {
    statusCode: 404,
    statusDescription: "Not Found",
    headers: {
      "content-type": { value: "text/html; charset=utf-8" },
      "cache-control": { value: "no-store" },
    },
    body: { encoding: "text", data: NOT_FOUND },
  };
}
