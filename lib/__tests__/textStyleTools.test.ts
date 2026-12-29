import { expect, it } from "vitest";
import { keepsStyleFocus } from "@/components/chat/TextStyleTools";

it("keeps focus between the field and its buttons, and closes on leaving both", () => {
  const field = {} as HTMLTextAreaElement;
  const button = {} as HTMLButtonElement;
  const bar = { contains: (target: Node) => target === button } as HTMLDivElement;
  expect(keepsStyleFocus(field, bar, button)).toBe(true);
  expect(keepsStyleFocus(field, bar, field)).toBe(true);
  expect(keepsStyleFocus(field, bar, {} as HTMLButtonElement)).toBe(false);
  expect(keepsStyleFocus(field, bar, null)).toBe(false);
});
