// TEMPORARY (ticket #666 measurement only): logs how long each Puppeteer page call takes.
import { Page, ElementHandle } from 'puppeteer';
import { appendFileSync } from 'node:fs';
const file = process.env.CHAT_DIAG_TIMING;
if (file) {
  const t0 = Date.now(), totals = {};
  const wrap = (proto, kind, methods) => {
    for (const method of methods) {
      const original = proto[method];
      if (typeof original !== 'function') continue;
      proto[method] = async function (...args) {
        const began = Date.now();
        try { return await original.apply(this, args); }
        finally {
          const ms = Date.now() - began, key = `${kind}.${method}`;
          (totals[key] ??= { n: 0, ms: 0 }).n++; totals[key].ms += ms;
          const what = args.slice(0, 3).map(a => (typeof a === 'function' ? a.toString() : JSON.stringify(a) ?? '')).join(' | ').replace(/\s+/g, ' ').slice(0, 140);
          try { appendFileSync(file, `${((began - t0) / 1000).toFixed(1).padStart(7)} ${String(ms).padStart(6)}ms ${key} ${what}\n`); } catch {}
        }
      };
    }
  };
  wrap(Page.prototype, 'page', ['waitForSelector', 'waitForFunction', '$eval', '$$eval', '$', 'click', 'type', 'focus', 'goto', 'reload', 'evaluate', 'evaluateHandle', 'screenshot', 'select', 'setViewport', 'close']);
  wrap(ElementHandle.prototype, 'handle', ['screenshot', 'click']);
  process.on('exit', () => { try { appendFileSync(file, `TOTALS after ${((Date.now() - t0) / 1000).toFixed(1)}s ${JSON.stringify(totals)}\n`); } catch {} });
}
