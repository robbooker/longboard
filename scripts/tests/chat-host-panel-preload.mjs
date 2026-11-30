// Loaded into the Next dev server for chat-host-panel-browser.mjs: redirects Ably REST publishes
// (both global fetch used by @ably/pubsub-server and https.request) to the test's local hub on
// 127.0.0.1:54973 over plain HTTP. No real Ably is ever reached.
import http from 'node:http';
import https from 'node:https';
const HUB = { host: '127.0.0.1', port: 54973 };
const isAblyHost = (host) => /(^|\.)ably(-realtime)?\.(io|net|com)$/.test(String(host || ''));

const originalRequest = https.request;
https.request = function (...args) {
  let url = null, options = {}, callback;
  for (const a of args) {
    if (typeof a === 'string' || a instanceof URL) url = new URL(String(a));
    else if (typeof a === 'function') callback = a;
    else if (a && typeof a === 'object') options = a;
  }
  const host = url?.hostname || options.hostname || String(options.host || '').split(':')[0];
  if (!isAblyHost(host)) return originalRequest.apply(this, args);
  const { agent: _a, createConnection: _c, servername: _s, ...rest } = options;
  const redirected = {
    ...rest,
    protocol: 'http:',
    hostname: HUB.host,
    host: HUB.host,
    port: HUB.port,
    path: url ? url.pathname + url.search : options.path,
  };
  return callback ? http.request(redirected, callback) : http.request(redirected);
};

const originalFetch = globalThis.fetch;
if (typeof originalFetch === 'function') {
  globalThis.fetch = function (input, init) {
    try {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
      if (rawUrl) {
        const parsed = new URL(rawUrl);
        if (isAblyHost(parsed.hostname)) {
          const target = `http://${HUB.host}:${HUB.port}${parsed.pathname}${parsed.search}`;
          return originalFetch.call(this, typeof input === 'string' || input instanceof URL ? target : new Request(target, input), init);
        }
      }
    } catch {
      // Fall through to originalFetch.
    }
    return originalFetch.call(this, input, init);
  };
}
