import Anthropic from "@anthropic-ai/sdk";

export const CHAT_HELPER_MODEL = "claude-haiku-5-5";
export const CHAT_HELPER_MAX_TOKENS = 2000;
export const CHAT_HELPER_TIMEOUT_MS = 20_000;

export type ChatHelperMessage = {
  role: "user" | "assistant";
  text: string;
};

export type ChatHelperToolCall = {
  name: string;
  input: unknown;
};

export type ChatHelperModelRequest = {
  /** Stable instructions for the helper, cached by Anthropic. */
  system: string;
  /** Per-request schedule/live facts sent as an uncached second system text block. */
  systemFacts?: string;
  /** Catalog tools plus offer_choices. */
  tools: Anthropic.Tool[];
  /** Conversation turns only (no member identity, email, id, room messages, or settings). */
  messages: readonly ChatHelperMessage[];
};

export type ChatHelperModelResponse = {
  text: string;
  toolCalls: ChatHelperToolCall[];
};

export type ChatHelperModel = (request: ChatHelperModelRequest) => Promise<ChatHelperModelResponse>;

export class ChatHelperModelError extends Error {
  readonly code: "busy" | "unavailable";
  constructor(code: "busy" | "unavailable", message: string) {
    super(message);
    this.name = "ChatHelperModelError";
    this.code = code;
  }
}

/**
 * Normalizes validated conversation turns into Anthropic's alternating user/assistant format.
 * Drops any leading assistant turn and merges consecutive same-role turns so the API always
 * accepts the payload.
 */
function toAnthropicMessages(messages: readonly ChatHelperMessage[]): Anthropic.MessageParam[] {
  const result: Anthropic.MessageParam[] = [];
  for (const msg of messages) {
    if (result.length === 0 && msg.role !== "user") continue;
    const prev = result[result.length - 1];
    if (prev && prev.role === msg.role && typeof prev.content === "string") {
      prev.content = `${prev.content}\n${msg.text}`;
    } else {
      result.push({ role: msg.role, content: msg.text });
    }
  }
  return result;
}

function apiErrorSummary(error: { status?: unknown; type?: unknown; requestID?: unknown; name?: string }): string {
  const parts: string[] = [];
  if (typeof error.status === "number") parts.push(`status=${error.status}`);
  if (typeof error.type === "string" && error.type) parts.push(`type=${error.type}`);
  if (typeof error.requestID === "string" && error.requestID) parts.push(`request_id=${error.requestID}`);
  return parts.length > 0 ? parts.join(" ") : (error.name || "anthropic_error");
}

function classifyAnthropicError(error: unknown): ChatHelperModelError {
  if (error instanceof ChatHelperModelError) return error;
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ChatHelperModelError("busy", `timeout ${apiErrorSummary(error)}`);
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ChatHelperModelError("busy", apiErrorSummary(error));
  }
  if (error instanceof Anthropic.APIError) {
    const busy =
      error.status === 429 ||
      error.status === 529 ||
      error.type === "rate_limit_error" ||
      error.type === "overloaded_error";
    return new ChatHelperModelError(busy ? "busy" : "unavailable", apiErrorSummary(error));
  }
  return new ChatHelperModelError("unavailable", "anthropic_failed");
}

export const claudeChatHelperModel: ChatHelperModel = async (request) => {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new ChatHelperModelError("unavailable", "anthropic_not_configured");
  }
  const messages = toAnthropicMessages(request.messages);
  if (messages.length === 0) {
    throw new ChatHelperModelError("unavailable", "empty_conversation");
  }

  const client = new Anthropic({
    timeout: CHAT_HELPER_TIMEOUT_MS,
    maxRetries: 0,
  });

  const system: Anthropic.TextBlockParam[] = [
    {
      type: "text",
      text: request.system,
      cache_control: { type: "ephemeral" },
    },
  ];
  const facts = request.systemFacts?.trim();
  if (facts) {
    system.push({
      type: "text",
      text: facts,
    });
  }

  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model: CHAT_HELPER_MODEL,
      max_tokens: CHAT_HELPER_MAX_TOKENS,
      // Thinking is on by default for this model and counts toward max_tokens; keep effort low.
      output_config: { effort: "low" },
      system,
      tools: request.tools,
      tool_choice: { type: "auto" },
      messages,
    });
  } catch (error) {
    throw classifyAnthropicError(error);
  }

  if (response.stop_reason === "refusal") {
    return {
      text: "I can only help with using the chat app and your webinar schedule.",
      toolCalls: [],
    };
  }
  if (response.stop_reason === "max_tokens") {
    throw new ChatHelperModelError("busy", "model_cut_off");
  }

  // Skip thinking and redacted_thinking content blocks; collect only text and tool_use blocks.
  const textParts: string[] = [];
  const toolCalls: ChatHelperToolCall[] = [];
  for (const block of response.content) {
    if (block.type === "thinking" || block.type === "redacted_thinking") continue;
    if (block.type === "text") {
      textParts.push(block.text);
    } else if (block.type === "tool_use") {
      toolCalls.push({ name: block.name, input: block.input });
    }
  }
  const text = textParts.join(" ").trim();

  if (!text && toolCalls.length === 0) {
    throw new ChatHelperModelError("unavailable", "model_empty");
  }

  return { text, toolCalls };
};
