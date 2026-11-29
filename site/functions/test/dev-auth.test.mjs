// site/functions/test/dev-auth.test.mjs - Fixtures for dev.neon1.tech's sign-in (dev-auth.mjs), run
// with node --test. The keys and Cognito's user pool API are fakes; CloudFront-shaped events in.

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { makeHandler } from "../dev-auth.mjs";


// --- Fakes: two keys, a config like Terraform's, and a user pool that answers as told ---


const keys = { link: "L".repeat(43), session: "S".repeat(43) };
const config = {
  clientId: "client123",
  issuer: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool",
  group: "dev-access",
};

let pool;          // (action, body) => Cognito API JSON, or throws
let called = [];
const handler = makeHandler({
  config,
  keys: async () => keys,
  idp: async (action, body) => { called.push({ action, body }); return pool(action, body); },
});

/** A form post to /__signin, as CloudFront hands it over */
function submit(fields, querystring = `k=${keys.link}`) {
  const e = event("/__signin", querystring);
  Object.assign(e.Records[0].cf.request, { method: "POST", body: { encoding: "base64", data: Buffer.from(String(new URLSearchParams(fields))).toString("base64"), inputTruncated: false } });
  return handler(e);
}
const refuse = (name) => () => { throw Object.assign(new Error(name), { name }); };

/** A viewer request for a path, query string, and cookie header */
function event(uri, querystring = "", cookie = "") {
  const headers = cookie ? { cookie: [{ key: "Cookie", value: cookie }] } : {};
  return { Records: [{ cf: { request: { uri, querystring, headers } } }] };
}

/** An unsigned JWT carrying these claims (the endpoint is trusted over TLS, so no signature is checked) */
const jwt = (c) => `x.${Buffer.from(JSON.stringify(c)).toString("base64url")}.y`;

/** The ID token Cognito would give a person, with overrides */
function idToken(extra = {}) {
  return jwt({ iss: config.issuer, aud: config.clientId, token_use: "id", exp: Math.floor(Date.now() / 1000) + 300, "cognito:groups": ["dev-access"], ...extra });
}

const set = (r) => r.headers["set-cookie"].map((h) => h.value);


// --- Step 1: the private sign-in address ---


test("without the right link key /__signin is the not-found page, signed in or not", async () => {
  const exp = Math.floor(Date.now() / 1000) + 100;
  const n1dev = `n1dev=${exp}.${crypto.createHmac("sha256", keys.session).update(`n1dev|${exp}`).digest("hex")}`;
  const missing = (await handler(event("/anything-else"))).body;
  for (const qs of ["", "k=", "k=nope", `k=${keys.link}x`]) {
    for (const jar of ["", n1dev]) {
      const r = await handler(event("/__signin", qs, jar));
      assert.equal(r.status, "404", qs);
      assert.equal(r.body, missing);
    }
  }
});

test("the page's styles and script are exactly the files, so the header's hashes allow them", async () => {
  const r = await handler(event("/__signin", `k=${keys.link}`));
  assert.equal(/<style>([\s\S]*?)<\/style>/.exec(r.body)[1], readFileSync(new URL("../signin.css", import.meta.url), "utf8"));
  assert.equal(/<script type="module">([\s\S]*?)<\/script>/.exec(r.body)[1], readFileSync(new URL("../signin.js", import.meta.url), "utf8"));
  assert.ok(!r.body.includes(keys.link));
  assert.ok(!r.body.includes("oauth2/authorize"), "sign-in never leaves this page");
});

test("a signed-in device that opens /__signin goes straight home", async () => {
  const exp = Math.floor(Date.now() / 1000) + 100;
  const n1dev = `n1dev=${exp}.${crypto.createHmac("sha256", keys.session).update(`n1dev|${exp}`).digest("hex")}`;
  assert.equal((await handler(event("/__signin", `k=${keys.link}`, n1dev))).headers.location[0].value, "/");
});


// --- The emailed code, on neon1's own forms ---


test("a post without the link key gets the 404 and never reaches Cognito", async () => {
  called = [];
  for (const qs of ["", "k=nope"]) assert.equal((await submit({ username: "a@neon1.example" }, qs)).status, "404");
  assert.equal(called.length, 0);
});

test("the email sends a code; the code step is marked up for password managers", async () => {
  called = [];
  pool = () => ({ ChallengeName: "EMAIL_OTP", Session: "sess-1" });
  const r = await submit({ username: " a@neon1.example " });
  assert.equal(r.status, "200");
  assert.deepEqual(called[0].body.AuthParameters, { USERNAME: "a@neon1.example" });
  for (const part of ['name="username" autocomplete="username" value="a@neon1.example"', 'name="session" value="sess-1"', 'name="code" type="text" inputmode="numeric" autocomplete="one-time-code"']) assert.ok(r.body.includes(part), part);
  assert.ok(!r.body.includes(keys.link));
});

test("an email without a passkey is mailed a code at once, with no passkey offer", async () => {
  called = [];
  pool = (action) => (action === "InitiateAuth" ? { ChallengeName: "SELECT_CHALLENGE", Session: "pick", AvailableChallenges: ["EMAIL_OTP", "PASSWORD"] } : { ChallengeName: "EMAIL_OTP", Session: "sess-2" });
  const r = await submit({ username: "a@neon1.example" });
  assert.match(r.body, /value="sess-2"/);
  assert.ok(!r.body.includes('name="passkey"'));
  assert.equal(called[1].body.ChallengeResponses.ANSWER, "EMAIL_OTP");
});

test("a member's right code gets the cookie and goes home", async () => {
  pool = () => ({ AuthenticationResult: { IdToken: idToken() } });
  called = [];
  const r = await submit({ username: "a@neon1.example", session: "sess-1", code: "1234 5678" });
  assert.equal(r.status, "303");
  assert.equal(r.headers.location[0].value, "/");
  assert.match(set(r)[0], /^n1dev=\d+\.[0-9a-f]{64}; Max-Age=2592000; Path=\/; HttpOnly; Secure/);
  assert.equal(called[0].body.ChallengeResponses.EMAIL_OTP_CODE, "12345678");
});

test("a right code from outside the group, or a token for elsewhere, gets the 404", async () => {
  for (const extra of [{ "cognito:groups": ["other"] }, { aud: "other" }, { iss: "https://evil" }, { token_use: "access" }, { exp: 1 }]) {
    pool = () => ({ AuthenticationResult: { IdToken: idToken(extra) } });
    const r = await submit({ username: "a@neon1.example", session: "s", code: "1" });
    assert.equal(r.status, "404", JSON.stringify(extra));
  }
});

test("a wrong code asks again; an expired one or a limit goes back to the email", async () => {
  const typed = { username: "a@neon1.example", session: "sess-1", code: "00000000" };
  pool = refuse("CodeMismatchException");
  assert.match((await submit(typed)).body, /didn&#39;t match[\s\S]*value="sess-1"/);
  pool = refuse("NotAuthorizedException");
  assert.match((await submit(typed)).body, /code has expired[\s\S]*name="signin"/);
  pool = refuse("LimitExceededException");
  assert.match((await submit(typed)).body, /Too many tries[\s\S]*name="signin"/);
});

test("send a new code starts over for the same email, and typed text is escaped", async () => {
  called = [];
  pool = () => ({ ChallengeName: "EMAIL_OTP", Session: "sess-3" });
  const r = await submit({ username: '"><script>x</script>', session: "old", again: "1" });
  assert.equal(called[0].body.AuthParameters.PREFERRED_CHALLENGE, "EMAIL_OTP");
  assert.equal(called[0].action, "InitiateAuth");
  assert.ok(!r.body.includes("<script>x"));
});


// --- The email's link ---


/** Ask for a code, and give back the cookie that lets the email's link finish */
async function asked() {
  pool = () => ({ ChallengeName: "EMAIL_OTP", Session: "sess-link" });
  const r = await submit({ username: "a@neon1.example" });
  assert.match(set(r)[0], /^n1code=[^;]+; Max-Age=300; Path=\/__auth; HttpOnly; Secure; SameSite=Lax$/);
  return set(r)[0].split(";")[0];
}

/** A post to /__auth from the link's page */
function follow(code, cookie) {
  const e = event("/__auth", "", cookie);
  Object.assign(e.Records[0].cf.request, { method: "POST", body: { encoding: "base64", data: Buffer.from(`code=${code}`).toString("base64") } });
  return handler(e);
}

test("the email's link signs in the browser that asked for the code", async () => {
  const cookie = await asked();
  const page = await handler(event("/__auth", "", cookie));
  assert.match(page.body, /<form class="stack" name="link" method="post"><input type="hidden" name="code">/);
  pool = () => ({ AuthenticationResult: { IdToken: idToken() } });
  called = [];
  const r = await follow("12345678", cookie);
  assert.equal(r.status, "303");
  assert.deepEqual(called[0].body.ChallengeResponses, { USERNAME: "a@neon1.example", EMAIL_OTP_CODE: "12345678" });
  assert.equal(called[0].body.Session, "sess-link");
  assert.ok(set(r).some((c) => c.startsWith("n1code=; Max-Age=0")));
});

test("the link gets the 404 in a browser that didn't ask, and a used one says so", async () => {
  const cookie = await asked();
  called = [];
  for (const jar of ["", `${cookie}x`, "n1code=a.9999999999.b"]) {
    assert.equal((await handler(event("/__auth", "", jar))).status, "404");
    assert.equal((await follow("12345678", jar)).status, "404");
  }
  assert.equal(called.length, 0);
  pool = refuse("NotAuthorizedException");
  assert.match((await follow("12345678", cookie)).body, /link has expired or was already used/);
});


// --- A passkey, on the same page ---


// Cognito for an email that has a passkey
const withPasskey = (action, body) => {
  if (action === "InitiateAuth") return { ChallengeName: "SELECT_CHALLENGE", Session: "pick", AvailableChallenges: ["WEB_AUTHN", "EMAIL_OTP"] };
  assert.equal(body.ChallengeResponses.ANSWER, "WEB_AUTHN");
  return { ChallengeName: "WEB_AUTHN", Session: "sess-pk", ChallengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc","rpId":"dev.example"}' } };
};

test("an email with a passkey chooses it or a code, with Cognito's options on the page and no code sent", async () => {
  called = [];
  pool = withPasskey;
  const r = await submit({ username: "a@neon1.example" });
  assert.match(r.body, /data-options="\{&quot;challenge&quot;:&quot;abc&quot;/);
  assert.match(r.body, /data-use-passkey>Use my passkey<[\s\S]*name="again" value="1">Email me a code/);
  assert.ok(r.body.includes('name="session" value="sess-pk"'));
  assert.deepEqual(called.map((c) => c.action), ["InitiateAuth", "RespondToAuthChallenge"]);
  assert.equal(r.headers["set-cookie"], undefined);
});

test("a member's signed passkey gets the cookie; anyone else's gets the 404", async () => {
  const signed = { username: "a@neon1.example", session: "sess-pk", passkey: '{"id":"x"}' };
  pool = () => ({ AuthenticationResult: { IdToken: idToken() } });
  called = [];
  const r = await submit(signed);
  assert.equal(r.status, "303");
  const [exp, mac] = set(r)[0].split(";")[0].split("=")[1].split(".");
  assert.equal(mac, crypto.createHmac("sha256", keys.session).update(`n1dev|${exp}`).digest("hex"));
  assert.equal(called[0].body.ChallengeName, "WEB_AUTHN");
  assert.equal(called[0].body.ChallengeResponses.CREDENTIAL, '{"id":"x"}');
  pool = () => ({ AuthenticationResult: { IdToken: idToken({ "cognito:groups": [] }) } });
  assert.equal((await submit(signed)).status, "404");
  pool = refuse("NotAuthorizedException");
  assert.match((await submit(signed)).body, /passkey didn&#39;t go through[\s\S]*name="signin"/);
});


// --- /__auth without a pending code, and broken keys ---


test("/__auth sends a signed-in device home and gives anyone else the 404, old OAuth codes included", async () => {
  const exp = Math.floor(Date.now() / 1000) + 100;
  const n1dev = `n1dev=${exp}.${crypto.createHmac("sha256", keys.session).update(`n1dev|${exp}`).digest("hex")}`;
  assert.equal((await handler(event("/__auth", "", n1dev))).headers.location[0].value, "/");
  called = [];
  assert.equal((await handler(event("/__auth", ""))).status, "404");
  assert.equal((await handler(event("/__auth", "code=abc&state=x"))).status, "404");
  assert.equal((await handler(event("/__auth", "", `n1dev=${exp}.beef`))).status, "404");
  assert.equal(called.length, 0);
});

test("missing or short keys keep everything closed, as the not-found page", async () => {
  const weak = makeHandler({ config, keys: async () => ({ link: "", session: "" }) });
  assert.equal((await weak(event("/__signin", "k="))).status, "404");
  const broken = makeHandler({ config, keys: async () => { throw new Error("ssm down"); } });
  assert.equal((await broken(event("/__signin", `k=${keys.link}`))).status, "404");
  const r = await handler(event("/anything-else"));
  assert.equal(r.status, "404");
  const router = readFileSync(new URL("../site-router.js", import.meta.url), "utf8");
  const page = (code) => /NOT_FOUND = ([\s\S]*?<\/html>';)/.exec(code)[1];
  assert.equal(r.body, new Function("return " + page(router))());
});
