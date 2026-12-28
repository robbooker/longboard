import { it } from "node:test";
import assert from "node:assert/strict";
import { createRelayServer } from "../server.mjs";
import { computeRelaySignature } from "../signature.mjs";
import { sealTokens } from "../seal.mjs";

const accountId = "ACC-1";
const clientOrderId = "rb-1";
const quoteReqID = "rb_loc-123abc";
const cases = [
  ["routes", {}, "GET"],
  ["getOrder", { clientOrderId }, "GET"],
  ["place", { order: { securityType: "Stock", symbol: "ABCD", side: "Buy", openClose: "Open", orderType: "Limit",
    orderQuantity: 100, timeInForce: "Day", limitPrice: 10, clientOrderId, route: "SMART" } }, "POST", true],
  ["cancel", { clientOrderId }, "DELETE"],
  ["cancelAll", {}, "DELETE"],
  ["cancel", { clientOrderId, forReplace: true }, "DELETE", true],
  ["locateQuote", { quote: { account: accountId, symbol: "ABCD", quantity: 100, quoteReqID } }, "POST", true],
  ["locateAccept", { accept: { accountId, quoteReqID } }, "POST", true],
  ["locateCancel", { cancel: { accountId, quoteReqID } }, "DELETE", true],
];

for (const env of ["paper", "live"]) {
  for (const liveTrading of ["off", "on"]) {
    it(`checks every signed action in memory for ${env} with live trading ${liveTrading}`, async () => {
      const now = 1750000000000;
      const key = Buffer.alloc(32, 42);
      const sealed = sealTokens(key, { v: 1, env, access: "fake", refresh: "fake", accessExpiresAt: now + 600000 });
      const calls = [];
      const [handle] = createRelayServer({
        clientSecret: "fake", sharedKey: "test-only", sealKeyBase64: key.toString("base64"),
        liveTrading, now: () => now, log: () => {},
        fetchImpl: async (_, init) => {
          calls.push(init.method);
          return Response.json({ locateQuoteSent: true, locateAcceptSent: true, locateCancelSent: true, clientOrderId });
        },
      }).listeners("request");
      for (const [index, [action, fields, method, gated]] of cases.entries()) {
        const body = JSON.stringify({ action, sealed, accountId, ...fields });
        const nonce = String(index).padStart(24, "0");
        const time = String(now);
        const sig = computeRelaySignature("test-only", { time, nonce, method: "POST", path: "/trade", body });
        const req = Object.assign([body], { method: "POST", url: "/trade", headers: {
          "x-relay-time": time, "x-relay-nonce": nonce, "x-relay-signature": sig,
        } });
        const standalone = (action === "cancel" || action === "cancelAll") && !gated;
        const reject = async (request) => {
          await handle(request, {
            writeHead(status) { assert.equal(status, 401); },
            end(payload) { assert.equal(JSON.parse(payload).error, "unauthorized"); },
          });
          assert.deepEqual(calls, []);
        };
        if (standalone) {
          await reject(Object.assign([body], { method: "POST", url: "/trade", headers: { ...req.headers, "x-relay-signature": "bad" } }));
        }
        let reply;
        await handle(req, { writeHead(status) { assert.equal(status, 200, action); }, end(payload) { reply = JSON.parse(payload); } });
        if (gated && env === "live" && liveTrading === "off") {
          assert.deepEqual(reply, { status: 403, error: "live_trading_off" }, action);
          assert.deepEqual(calls, [], action);
        } else {
          assert.deepEqual(calls.splice(0), [method], action);
          assert.equal(reply.ok, true, action);
          if (standalone) await reject(req); // Replay of the signed nonce.
        }
      }
    });
  }
}
