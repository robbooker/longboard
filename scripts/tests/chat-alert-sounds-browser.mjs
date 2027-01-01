import assert from "node:assert/strict";
import { build } from "esbuild";
import puppeteer from "puppeteer";

const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { useNotificationSound } from "./components/chat/hooks/useNotificationSound";
    function App() {
      const sound = window.sound = useNotificationSound();
      return <button onClick={() => sound.toggle(!sound.enabled)}>{sound.enabled ? "Mute" : "Enable"}</button>;
    }
    createRoot(document.body.appendChild(document.createElement("main"))).render(<App />);
  ` },
  bundle: true, write: false, platform: "browser",
});
const browser = await puppeteer.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.evaluate(() => {
    Object.defineProperty(window, "localStorage", { value: { getItem: () => null, setItem() {} } });
    window.notes = [];
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      const node = create.call(this);
      const set = node.frequency.setValueAtTime.bind(node.frequency);
      node.frequency.setValueAtTime = (hz, time) => {
        window.notes.push(hz);
        return set(hz, time);
      };
      return node;
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.waitForSelector("button");
  const observe = (id, category) => page.evaluate(({ id, category }) => {
    window.sound.observe([{ id, created_at: id, category, read_at: null }]);
    return window.notes.splice(0).filter((_, i) => i % 3 === 0);
  }, { id, category });
  assert.deepEqual(await observe("1", "mentions"), []);
  assert.deepEqual(await observe("2", "requests"), []);
  await page.click("button");
  await page.waitForFunction(() => window.sound.enabled);
  assert.deepEqual(await observe("2", "requests"), []);
  await page.evaluate(() => window.sound.test());
  assert.deepEqual(await page.evaluate(() => window.notes.splice(0)), [740, 740 * 2.72, 740 * 4.16]);
  assert.deepEqual(await observe("3", "replies"), [880, 660]);
  assert.deepEqual(await observe("3", "replies"), []);
  assert.deepEqual(await observe("4", "status"), [698, 523]);
  assert.deepEqual(await observe("5", "assistant"), [523, 659]);
  await page.click("button");
  assert.deepEqual(await observe("6", "mentions"), []);
} finally {
  await browser.close();
}
