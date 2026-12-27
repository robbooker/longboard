import { describe, it, expect, vi } from "vitest";
import { draftTwinCount, joinDraftTwins } from "../chatDraftTwins";

describe("one draft per conversation, wherever it is on screen", () => {
  it("tells the other composers of the same conversation what was typed, never the one typing", () => {
    const left = vi.fn(), right = vi.fn(), other = vi.fn();
    const a = joinDraftTwins("me:room:main", left);
    const b = joinDraftTwins("me:room:main", right);
    const c = joinDraftTwins("me:room:social", other);
    a.publish("hello");
    expect(right).toHaveBeenCalledWith("hello");
    expect(left).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    // Sending from one clears the other.
    b.publish("");
    expect(left).toHaveBeenCalledWith("");
    a.leave(); b.leave(); c.leave();
  });

  it("forgets a composer that has gone, and the conversation once nobody is left", () => {
    const left = vi.fn(), right = vi.fn();
    const a = joinDraftTwins("me:dm:1", left);
    const b = joinDraftTwins("me:dm:1", right);
    expect(draftTwinCount("me:dm:1")).toBe(2);
    b.leave();
    a.publish("still here");
    expect(right).not.toHaveBeenCalled();
    a.leave();
    expect(draftTwinCount("me:dm:1")).toBe(0);
    // A composer that left can be told to leave again without harm, and joining afresh works.
    a.leave();
    const again = joinDraftTwins("me:dm:1", left);
    expect(draftTwinCount("me:dm:1")).toBe(1);
    again.leave();
  });

  it("a lone composer publishes to nobody", () => {
    const only = vi.fn();
    const a = joinDraftTwins("me:room:gainers", only);
    expect(() => a.publish("x")).not.toThrow();
    expect(only).not.toHaveBeenCalled();
    a.leave();
  });
});
