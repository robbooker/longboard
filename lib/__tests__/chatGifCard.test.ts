import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

// As in production: a GIPHY key is set, and the lookup service must not be needed to show a GIF.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_GIPHY_API_KEY = "test-key";
});
import ChatMessageBody, { LinkedMessage } from "@/components/chat/ChatMessageBody";

const link = "https://giphy.com/gifs/J5f9W48uQqv7y";
const still = 'src="https://media.giphy.com/media/J5f9W48uQqv7y/giphy_s.gif"';

it("shows the GIF of a GIPHY link in a room or private message without asking GIPHY about it first", () => {
  const html = renderToStaticMarkup(createElement(ChatMessageBody, { body: link }));
  expect(html).toContain(still);
  expect(html).toContain("Play GIF");
  expect(html).not.toContain("Loading GIF");
});

it("shows the same GIF in a reply, under its words, with the short link", () => {
  const html = renderToStaticMarkup(createElement(LinkedMessage, { text: `Ouch ${link}` }));
  expect(html).toContain(still);
  expect(html).toContain("GIF ↗</a>");
  expect(html.indexOf("</p>")).toBeLessThan(html.indexOf(still));
});

it("adds nothing to a reply without a GIPHY link", () => {
  const html = renderToStaticMarkup(createElement(LinkedMessage, { text: "See https://example.com/cat.gif" }));
  expect(html).toContain(">https://example.com/cat.gif</a>");
  expect(html).not.toContain("<img");
});
