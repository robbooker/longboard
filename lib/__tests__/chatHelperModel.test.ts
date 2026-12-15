import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdkMock = vi.hoisted(() => {
  const create = vi.fn();
  const ctorArgs: unknown[] = [];

  class MockAPIError extends Error {
    readonly status: number | undefined;
    readonly type: string | null;
    readonly requestID: string | null;
    readonly error: unknown;
    constructor(
      status: number | undefined,
      error: unknown,
      message?: string,
      type: string | null = null,
      requestID: string | null = null,
    ) {
      super(message ?? "api_error");
      this.name = "APIError";
      this.status = status;
      this.error = error;
      this.type = type;
      this.requestID = requestID;
    }
  }

  class MockAPIConnectionTimeoutError extends MockAPIError {
    constructor(message = "Request timed out.") {
      super(undefined, undefined, message, null, null);
      this.name = "APIConnectionTimeoutError";
    }
  }

  class MockRateLimitError extends MockAPIError {
    constructor(
      error: unknown = { message: "secret rate limit body" },
      message = "rate limited",
      requestID: string | null = "req_rate_429",
    ) {
      super(429, error, message, "rate_limit_error", requestID);
      this.name = "RateLimitError";
    }
  }

  class MockAnthropic {
    static APIError = MockAPIError;
    static APIConnectionTimeoutError = MockAPIConnectionTimeoutError;
    static RateLimitError = MockRateLimitError;
    messages = { create };
    constructor(opts: unknown) {
      ctorArgs.push(opts);
    }
  }

  return {
    create,
    ctorArgs,
    MockAnthropic,
    MockAPIError,
    MockAPIConnectionTimeoutError,
    MockRateLimitError,
  };
});

vi.mock("@anthropic-ai/sdk", () => ({
  default: sdkMock.MockAnthropic,
}));

import { buildHelperTools } from "@/lib/chatHelperActions";
import {
  CHAT_HELPER_MAX_TOKENS,
  CHAT_HELPER_MODEL,
  CHAT_HELPER_TIMEOUT_MS,
  ChatHelperModelError,
  claudeChatHelperModel,
} from "@/lib/chatHelperModel";
import { CHAT_HELPER_SYSTEM_PROMPT } from "@/lib/chatHelperServer";

beforeEach(() => {
  vi.clearAllMocks();
  sdkMock.ctorArgs.length = 0;
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key-synthetic");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("claudeChatHelperModel SDK integration", () => {
  it("sends the exact expected request keys and values, with cache_control only on system", async () => {
    sdkMock.create.mockResolvedValue({
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "Would you like me to open Six view for you?" },
        { type: "tool_use", id: "toolu_1", name: "open_view", input: { view: "six" } },
      ],
    });

    const tools = buildHelperTools();
    const res = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools,
      messages: [{ role: "user", text: "Open the 6 view" }],
    });

    expect(sdkMock.ctorArgs).toEqual([
      { timeout: CHAT_HELPER_TIMEOUT_MS, maxRetries: 0 },
    ]);
    expect(sdkMock.create).toHaveBeenCalledTimes(1);

    const payload = sdkMock.create.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual([
      "max_tokens",
      "messages",
      "model",
      "output_config",
      "system",
      "tool_choice",
      "tools",
    ]);
    expect(payload.model).toBe(CHAT_HELPER_MODEL);
    expect(payload.max_tokens).toBe(2000);
    expect(CHAT_HELPER_MAX_TOKENS).toBe(2000);
    expect(payload.output_config).toEqual({ effort: "low" });
    expect(payload.tool_choice).toEqual({ type: "auto" });
    expect(payload.system).toEqual([
      {
        type: "text",
        text: CHAT_HELPER_SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" },
      },
    ]);
    // No tool should carry cache_control.
    const sentTools = payload.tools as Array<Record<string, unknown>>;
    expect(sentTools.length).toBe(tools.length);
    for (const tool of sentTools) {
      expect("cache_control" in tool).toBe(false);
    }
    expect(payload.messages).toEqual([{ role: "user", content: "Open the 6 view" }]);

    expect(res).toEqual({
      text: "Would you like me to open Six view for you?",
      toolCalls: [{ name: "open_view", input: { view: "six" } }],
    });
  });

  it("sends systemFacts as an uncached second system text block so the first block still caches", async () => {
    sdkMock.create.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "The next webinar is today at 7:15 AM Central in SS." }],
    });

    const facts = "Webinar facts (all times Central):\nCurrent time: Tuesday, December 15, 2026 at 6:30 AM Central";
    await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      systemFacts: facts,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "When is the next webinar?" }],
    });

    const payload = sdkMock.create.mock.calls[0][0] as { system: Array<Record<string, unknown>> };
    expect(payload.system).toEqual([
      {
        type: "text",
        text: CHAT_HELPER_SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" },
      },
      {
        type: "text",
        text: facts,
      },
    ]);
    expect("cache_control" in payload.system[1]).toBe(false);

    // Whitespace-only systemFacts does not add a second block.
    sdkMock.create.mockClear();
    await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      systemFacts: "   ",
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "Hello" }],
    });
    const payloadBlank = sdkMock.create.mock.calls[0][0] as { system: Array<Record<string, unknown>> };
    expect(payloadBlank.system).toHaveLength(1);
  });

  it("skips thinking and redacted_thinking blocks when reading a reply", async () => {
    sdkMock.create.mockResolvedValue({
      stop_reason: "tool_use",
      content: [
        { type: "thinking", thinking: "Internal scratchpad about themes", signature: "sig_1" },
        { type: "redacted_thinking", data: "redacted" },
        { type: "text", text: "Pick a lighter theme below." },
        {
          type: "tool_use",
          id: "toolu_2",
          name: "offer_choices",
          input: {
            choices: [
              { actionId: "set_theme", params: { theme: "light" } },
              { actionId: "set_theme", params: { theme: "paper" } },
            ],
          },
        },
      ],
    });

    const res = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "Show me light themes" }],
    });

    expect(res.text).toBe("Pick a lighter theme below.");
    expect(res.text).not.toContain("Internal scratchpad");
    expect(res.toolCalls).toEqual([
      {
        name: "offer_choices",
        input: {
          choices: [
            { actionId: "set_theme", params: { theme: "light" } },
            { actionId: "set_theme", params: { theme: "paper" } },
          ],
        },
      },
    ]);
  });

  it("handles stop_reason refusal with a safe plain reply and no tool calls", async () => {
    sdkMock.create.mockResolvedValue({
      stop_reason: "refusal",
      content: [{ type: "text", text: "Refused" }],
    });

    const res = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "Something disallowed" }],
    });

    expect(res).toEqual({
      text: "I can only help with using the chat app and your webinar schedule.",
      toolCalls: [],
    });
  });

  it("throws busy ChatHelperModelError on stop_reason max_tokens", async () => {
    sdkMock.create.mockResolvedValue({
      stop_reason: "max_tokens",
      content: [
        { type: "thinking", thinking: "Ran out of tokens thinking..." },
        { type: "text", text: "Cut off" },
      ],
    });

    await expect(
      claudeChatHelperModel({
        system: CHAT_HELPER_SYSTEM_PROMPT,
        tools: buildHelperTools(),
        messages: [{ role: "user", text: "Help" }],
      }),
    ).rejects.toMatchObject({
      name: "ChatHelperModelError",
      code: "busy",
      message: "model_cut_off",
    });
  });

  it("merges consecutive same-role turns and drops leading assistant turns", async () => {
    sdkMock.create.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "You can open it from the menu." }],
    });

    await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [
        { role: "assistant", text: "Stale greeting" },
        { role: "user", text: "First question" },
        { role: "user", text: "Second line" },
        { role: "assistant", text: "Part A" },
        { role: "assistant", text: "Part B" },
        { role: "user", text: "Follow up" },
      ],
    });

    const payload = sdkMock.create.mock.calls[0][0] as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(payload.messages).toEqual([
      { role: "user", content: "First question\nSecond line" },
      { role: "assistant", content: "Part A\nPart B" },
      { role: "user", content: "Follow up" },
    ]);
  });

  it("maps SDK errors to busy/unavailable and logs error.type and requestID without body text", async () => {
    const secretBody = "SENSITIVE_CONVERSATION_BODY_XYZ";

    // RateLimitError -> busy with type and request_id
    sdkMock.create.mockRejectedValueOnce(
      new sdkMock.MockRateLimitError({ body: secretBody }, `Failed: ${secretBody}`, "req_rl_01"),
    );
    const err1 = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "hi" }],
    }).catch((e) => e);
    expect(err1).toBeInstanceOf(ChatHelperModelError);
    expect(err1.code).toBe("busy");
    expect(err1.message).toContain("type=rate_limit_error");
    expect(err1.message).toContain("request_id=req_rl_01");
    expect(err1.message).not.toContain(secretBody);

    // 529 overloaded_error -> busy
    sdkMock.create.mockRejectedValueOnce(
      new sdkMock.MockAPIError(529, { body: secretBody }, secretBody, "overloaded_error", "req_ov_02"),
    );
    const err2 = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "hi" }],
    }).catch((e) => e);
    expect(err2).toBeInstanceOf(ChatHelperModelError);
    expect(err2.code).toBe("busy");
    expect(err2.message).toContain("status=529");
    expect(err2.message).toContain("type=overloaded_error");
    expect(err2.message).toContain("request_id=req_ov_02");
    expect(err2.message).not.toContain(secretBody);

    // Timeout -> busy
    sdkMock.create.mockRejectedValueOnce(new sdkMock.MockAPIConnectionTimeoutError(secretBody));
    const err3 = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "hi" }],
    }).catch((e) => e);
    expect(err3).toBeInstanceOf(ChatHelperModelError);
    expect(err3.code).toBe("busy");
    expect(err3.message).not.toContain(secretBody);

    // 500 internal server error -> unavailable with type and request_id
    sdkMock.create.mockRejectedValueOnce(
      new sdkMock.MockAPIError(500, { body: secretBody }, secretBody, "api_error", "req_500_03"),
    );
    const err4 = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "hi" }],
    }).catch((e) => e);
    expect(err4).toBeInstanceOf(ChatHelperModelError);
    expect(err4.code).toBe("unavailable");
    expect(err4.message).toContain("status=500");
    expect(err4.message).toContain("type=api_error");
    expect(err4.message).toContain("request_id=req_500_03");
    expect(err4.message).not.toContain(secretBody);

    // Missing API key -> unavailable
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const err5 = await claudeChatHelperModel({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(),
      messages: [{ role: "user", text: "hi" }],
    }).catch((e) => e);
    expect(err5).toBeInstanceOf(ChatHelperModelError);
    expect(err5.code).toBe("unavailable");
  });
});
