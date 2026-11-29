// site/functions/signin.js - The dev sign-in's look: the family and mode saved on this origin ("neon1.style", "neon1.mode", as the site and 1NEON keep them),
// Sentinel light until picked, painted before the first frame. dev-auth.mjs puts it in the page; the header policy allows exactly these bytes (sign-in.tf).
const root = document.documentElement;
const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const family = () => (["matrix", "stylized"].includes(get("neon1.style")) ? "matrix" : "sentinel");
const dark = () => get("neon1.mode") === "dark";
let held = null;
let rain = null;
function paint() {
  const style = held?.style ?? family(), night = held?.dark ?? dark();
  if (style === "sentinel") root.setAttribute("data-style", "sentinel"); else root.removeAttribute("data-style");
  root.setAttribute("data-theme", night ? "matrix" : "awake");
  document.querySelector(".theme-sw")?.setAttribute("aria-checked", String(night));
  document.querySelectorAll("[data-look]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.look === style)));
  // The rain falls only in Matrix dark; it loads once and rests in the other looks
  const wet = style === "matrix" && night && document.getElementById("rain");
  if (wet && !rain) rain = import("/shared/rain.js").then((m) => m.rain({ canvas: document.getElementById("rain"), lens: document.getElementById("lens"), panes: () => document.querySelectorAll(".panel, .n1-logo") })).catch(() => null);
  rain?.then((r) => r?.setRunning(Boolean(wet)));
}
function pick(style, night) {
  set("neon1.style", style);
  set("neon1.mode", night ? "dark" : "light");
  set("neon1.theme.shared", "1");
  // With storage blocked the pick still holds on this page
  held = family() === style && dark() === night ? null : { style, dark: night };
  paint();
}
// The email's link carries the code after "#", which browsers never send to a server. Take it out of
// the address and post it
function useLink() {
  const form = document.forms.namedItem("link");
  const found = /^#code=(\d{6,8})$/.exec(location.hash);
  if (!form || !found) return;
  history.replaceState(null, "", location.pathname);
  form.elements.namedItem("code").value = found[1];
  form.requestSubmit();
}
// WebAuthn's binary fields travel as base64url
const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const toB64 = (b) => (b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : null);
// 1NEON's passkeyAssertion (neon1-1NEON apps/web/src/lib/passkey.ts): Cognito's options in, its CREDENTIAL value out
async function passkeyAssertion(options) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: fromB64(options.challenge),
      timeout: options.timeout,
      rpId: options.rpId,
      userVerification: options.userVerification,
      allowCredentials: options.allowCredentials?.map((c) => ({ ...c, id: fromB64(c.id) })),
    },
  });
  if (!cred) throw new Error("No passkey was chosen.");
  const r = cred.response;
  return JSON.stringify({
    id: cred.id,
    rawId: toB64(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults(),
    response: {
      clientDataJSON: toB64(r.clientDataJSON),
      authenticatorData: toB64(r.authenticatorData),
      signature: toB64(r.signature),
      userHandle: toB64(r.userHandle),
    },
  });
}
function usePasskey() {
  const form = document.forms.namedItem("passkey");
  const button = form?.querySelector("[data-use-passkey]");
  if (!button) return;
  const problem = document.querySelector("[data-passkey-problem]");
  button.addEventListener("click", async () => {
    button.disabled = true;
    problem.hidden = true;
    try {
      form.elements.namedItem("passkey").value = await passkeyAssertion(JSON.parse(form.dataset.options));
      form.requestSubmit();
    } catch {
      problem.hidden = false;
      button.disabled = false;
    }
  });
}
paint();
addEventListener("DOMContentLoaded", () => {
  useLink();
  usePasskey();
  const now = () => ({ style: held?.style ?? family(), dark: held?.dark ?? dark() });
  document.querySelector(".theme-sw").addEventListener("click", () => pick(now().style, !now().dark));
  document.querySelectorAll("[data-look]").forEach((b) => b.addEventListener("click", () => pick(b.dataset.look, now().dark)));
  paint();
});
addEventListener("storage", paint);
addEventListener("pageshow", paint);
