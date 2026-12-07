// Preloaded into the app's server process (node --require ... next start). Node's HTTP server cuts any
// request that takes longer than 300 s to arrive (`requestTimeout`), and Next does not expose it. That
// ended a 150 MB upload at about 5.5 minutes, so a phone on under ~4 Mbps could never finish one even
// though the upload route allows up to 30 minutes at the minimum pace (src/lib/media/upload-pace.ts).
// This makes every server created in the process take a longer request timeout (default 32 minutes: the
// 30-minute upload deadline plus slack). The app listens on loopback behind nginx, which bounds header
// and body stalls at the edge; the app's own pace policy cuts uploads that crawl.
// Settings (seconds, whole numbers): BEACHHERO_REQUEST_TIMEOUT_SECONDS (default 1920, 60-7200 in
// production), BEACHHERO_TIMEOUT_CHECK_SECONDS (default 30: how often Node looks; tests use 1).
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload: node --require cannot load ESM */
"use strict";
const http = require("node:http");
const https = require("node:https");

function seconds(name, fallback, min, max) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

// Below 60 s only in a test process (NODE_ENV is "test" there); production keeps the floor.
const floor = process.env.BEACHHERO_HTTP_TIMEOUT_TEST === "1" ? 1 : 60;
const requestTimeout = seconds("BEACHHERO_REQUEST_TIMEOUT_SECONDS", 1920, floor, 7200) * 1000;
const connectionsCheckingInterval = seconds("BEACHHERO_TIMEOUT_CHECK_SECONDS", 30, floor === 1 ? 1 : 5, 300) * 1000;
const headersTimeout = Math.min(60_000, requestTimeout);

function widen(create) {
  return function createServer(...args) {
    const listener = typeof args[args.length - 1] === "function" ? args.pop() : undefined;
    const options = { requestTimeout, headersTimeout, connectionsCheckingInterval, ...(args[0] ?? {}) };
    return listener ? create.call(this, options, listener) : create.call(this, options);
  };
}

http.createServer = widen(http.createServer);
https.createServer = widen(https.createServer);
module.exports = { requestTimeout, headersTimeout, connectionsCheckingInterval };
