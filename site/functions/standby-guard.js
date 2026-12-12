// site/functions/standby-guard.js - CloudFront Function for the APIs behind neon1.tech (/1NEON/api/*
// and /chat/api/*). With the standby switch on, they answer 503 instead of reaching their backends;
// otherwise the request passes untouched. The switch is the "standby" key in the release store.

import cf from 'cloudfront';


var kvs = cf.kvs();


// Whether a switch value is a standby screen (the same values as site-router.js)
function isOn(v) {
  return v === "on";
}


// 503 while standby is on; the request untouched otherwise, or when the store can't answer
function handler(event) {
  return kvs.get("standby").then(
    function (v) { return isOn(v) ? down() : event.request; },
    function () { return event.request; }
  );
}


// A short JSON body, never cached


function down() {
  return {
    statusCode: 503,
    statusDescription: "Service Unavailable",
    headers: {
      "content-type": { value: "application/json" },
      "cache-control": { value: "no-store" },
      "retry-after": { value: "3600" },
    },
    body: { encoding: "text", data: '{"error":"standby"}' },
  };
}
