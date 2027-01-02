import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseRobTopStocksText } from "@/lib/charts/robTopStocks";

it("uses the shared list permission for editing", () => {
  const workspace = readFileSync("components/charts/StackChartsWorkspace.tsx", "utf8");
  const shared = readFileSync("lib/charts/robTopStocks.ts", "utf8");
  expect(workspace).toContain("robTopStocks.canEdit");
  expect(workspace).toContain("isRobListEditor && !robListEditing");
  expect(workspace).toContain("isRobListEditor && robListEditing");
  expect(workspace + shared).not.toMatch(/updatedByEmail|[\w.+-]+@[\w.-]+\.[a-z]+/i);
  expect(parseRobTopStocksText("abc, $DEF\nABC")).toEqual(["ABC", "DEF"]);
});
