import type Anthropic from "@anthropic-ai/sdk";
import { CHAT_PALETTES, CHAT_THEME_VALUES, type ChatLook, type ChatTheme } from "@/lib/chatTheme";
import {
  CHAT_TEXT_SIZES,
  CHAT_TEXT_SIZE_IDS,
  CHAT_TEXT_SIZE_STEPS,
  CHAT_TEXT_SIZE_WHERE,
  chatTextSizeLabel,
  parseChatTextSize,
  stepChatTextSize,
  type ChatTextSize,
  type ChatTextSizeStep,
} from "@/lib/chatTextSize";
import { TOAST_KINDS, type ToastKind } from "@/lib/chatToastsSwitches";
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";

export const CHAT_HELPER_VIEWS = [
  { id: "single", label: "Single chat", path: "/chat" },
  { id: "dual", label: "Dual view", path: "/chat/dual" },
  { id: "quad", label: "Quad view", path: "/chat/quad" },
  { id: "six", label: "Six view", path: "/chat/six" },
] as const;

export type ChatHelperViewId = (typeof CHAT_HELPER_VIEWS)[number]["id"];
const VIEW_IDS = CHAT_HELPER_VIEWS.map((view) => view.id) as readonly ChatHelperViewId[];

export const CHAT_HELPER_THEMES: ReadonlyArray<{
  id: ChatLook;
  label: string;
  tone: "dark" | "light";
  kind: "theme" | "palette";
}> = [
  { id: "dark", label: "Dark", tone: "dark", kind: "theme" },
  { id: "light", label: "Light", tone: "light", kind: "theme" },
  { id: "blade-runner", label: "Blade Runner", tone: "dark", kind: "theme" },
  { id: "terminal", label: "Terminal", tone: "dark", kind: "theme" },
  { id: "paper-terminal", label: "Paper Terminal", tone: "light", kind: "theme" },
  { id: "paper-mono", label: "Paper Mono", tone: "light", kind: "theme" },
  { id: "clean", label: "Clean", tone: "light", kind: "theme" },
  { id: "juniper", label: "Juniper", tone: "light", kind: "theme" },
  { id: "linden", label: "Linden", tone: "light", kind: "theme" },
  { id: "rowan", label: "Rowan", tone: "dark", kind: "theme" },
  { id: "alder", label: "Alder", tone: "light", kind: "theme" },
  ...CHAT_PALETTES.map((palette) => ({
    id: palette.id as ChatLook,
    label: palette.label,
    tone: palette.base,
    kind: "palette" as const,
  })),
];

// Compile-time check that every base ChatTheme is listed above.
const _allBaseThemesCovered: readonly ChatTheme[] = CHAT_THEME_VALUES;
void _allBaseThemesCovered;

const THEME_IDS = CHAT_HELPER_THEMES.map((item) => item.id) as readonly ChatLook[];

/**
 * Rooms offered by the helper catalog. The private "admins" room is intentionally excluded so the
 * helper never advertises or navigates to it. The client still checks allowedRooms before switching.
 */
export const CHAT_HELPER_ROOMS = CHAT_ROOMS.filter(
  (room): room is Exclude<(typeof CHAT_ROOMS)[number], { slug: "admins" | "mgmt" }> =>
    room.slug !== "admins" && room.slug !== "mgmt",
);

export type ChatHelperRoomSlug = (typeof CHAT_HELPER_ROOMS)[number]["slug"];
const ROOM_SLUGS = CHAT_HELPER_ROOMS.map((room) => room.slug) as readonly ChatHelperRoomSlug[];

export const CHAT_HELPER_SETTINGS_PANELS = [
  { id: "profile", label: "Profile settings" },
  { id: "themes", label: "Themes and colours" },
  { id: "location", label: "Location and time settings" },
  { id: "notifications", label: "Phone notifications" },
  { id: "dm", label: "DM settings" },
  { id: "install", label: "Install on phone guide" },
] as const;

export type ChatHelperSettingsPanel = (typeof CHAT_HELPER_SETTINGS_PANELS)[number]["id"];
const SETTINGS_PANEL_IDS = CHAT_HELPER_SETTINGS_PANELS.map(
  (panel) => panel.id,
) as readonly ChatHelperSettingsPanel[];

export const CHAT_HELPER_PAGES = [
  { id: "faq", label: "FAQ" },
  { id: "webinar-calendar", label: "Webinar calendar" },
  { id: "goal-grid", label: "Goal Grid" },
] as const;

export type ChatHelperPageId = (typeof CHAT_HELPER_PAGES)[number]["id"];
const PAGE_IDS = CHAT_HELPER_PAGES.map((page) => page.id) as readonly ChatHelperPageId[];

export const CHAT_HELPER_POPUP_ALERT_STATES = ["on", "off"] as const;
export type ChatHelperPopupAlertState = (typeof CHAT_HELPER_POPUP_ALERT_STATES)[number];

const POPUP_ALERT_DESCRIPTIONS: Record<ToastKind, string> = {
  mentions: "a pop-up inside the app for mentions and DMs from other rooms",
  webinar: "a pop-up inside the app when a webinar goes live",
  superstar: "a pop-up inside the app for a new Superstar Short stock alert at 200% or more",
  club: "a pop-up inside the app for every new Booker Stock Club alert, each new stock pick posted in the Booker Stock Club room; members also call these stock club alerts, club alerts or BSC alerts",
};

function formatPopupAlertDescriptionList(kinds: readonly ToastKind[]): string {
  return kinds
    .map((kind) => (POPUP_ALERT_DESCRIPTIONS[kind] ? `${kind} (${POPUP_ALERT_DESCRIPTIONS[kind]})` : kind))
    .join(", ");
}

/** What set_text_size takes: one of the five sizes, or one step up or down from the size on screen. */
export type ChatHelperTextSizeChoice = ChatTextSize | ChatTextSizeStep;
const TEXT_SIZE_CHOICES: readonly ChatHelperTextSizeChoice[] = [...CHAT_TEXT_SIZE_IDS, ...CHAT_TEXT_SIZE_STEPS];
const textSizeDescriptionList = CHAT_TEXT_SIZES.map((size) => `${size.id} (${size.label})`).join(", ");

export type HelperParamSchema =
  | {
      type: "enum";
      values: readonly string[];
      description: string;
    }
  | {
      type: "string";
      maxLength: number;
      description: string;
    };

export type HelperActionParamsById = {
  open_view: { view: ChatHelperViewId };
  set_theme: { theme: ChatLook };
  set_text_size: { size: ChatHelperTextSizeChoice };
  set_popup_alert: { alert: ToastKind; on: ChatHelperPopupAlertState };
  open_room: { room: ChatHelperRoomSlug };
  open_settings: { panel: ChatHelperSettingsPanel };
  open_search: Record<string, never>;
  open_popout: Record<string, never>;
  open_quick_switcher: Record<string, never>;
  open_page: { page: ChatHelperPageId };
  jump_to_latest: Record<string, never>;
};

export type HelperActionId = keyof HelperActionParamsById;

export type HelperActionSpec<Id extends HelperActionId = HelperActionId> = {
  id: Id;
  title: string;
  description: string;
  params: Readonly<Record<string, HelperParamSchema>>;
  confirm: boolean;
};

const themeDescriptionList = CHAT_HELPER_THEMES.map((t) => `${t.id} (${t.label}, ${t.tone})`).join(", ");
const roomDescriptionList = CHAT_HELPER_ROOMS.map((r) => `${r.slug} (${r.label})`).join(", ");
const popupAlertDescriptionList = formatPopupAlertDescriptionList(TOAST_KINDS);

export const CHAT_HELPER_CATALOG: ReadonlyArray<HelperActionSpec> = [
  {
    id: "open_view",
    title: "Switch chat view",
    description:
      "Switch the chat layout view: single (Single chat, 1 room), dual (Dual view, 2 panes side by side), quad (Quad view, 4 panes), or six (Six view, 6 cards on wide screens).",
    params: {
      view: {
        type: "enum",
        values: VIEW_IDS,
        description: "The layout view to open: single, dual, quad, or six.",
      },
    },
    confirm: true,
  },
  {
    id: "set_theme",
    title: "Change chat theme",
    description: `Change the chat theme or colour combination. Available choices: ${themeDescriptionList}.`,
    params: {
      theme: {
        type: "enum",
        values: THEME_IDS,
        description: "Theme or colour combination id.",
      },
    },
    confirm: true,
  },
  {
    id: "set_text_size",
    title: "Change text size",
    description: `Change how big the text is in the chat app (messages, names, the room list, the message box, menus and tables). Sizes, smallest to largest: ${textSizeDescriptionList}. Use bigger or smaller for one step from the member's current size, when they ask for bigger or smaller text or say the text is too small or too big to read. Use m when they ask for the normal, standard or default text size. Use xxl for the largest text and s for the smallest. The setting is also in ${CHAT_TEXT_SIZE_WHERE}.`,
    params: {
      size: {
        type: "enum",
        values: TEXT_SIZE_CHOICES,
        description: `A size id (${CHAT_TEXT_SIZE_IDS.join(", ")}), or bigger or smaller for one step from the current size.`,
      },
    },
    confirm: true,
  },
  {
    id: "set_popup_alert",
    title: "Change pop-up alerts",
    description: `Turn an in-app pop-up (toast) alert on or off while the chat app is open. Available alerts: ${popupAlertDescriptionList}. These are in-app pop-ups only, different from phone notifications (use open_settings with panel notifications for phone notifications).`,
    params: {
      alert: {
        type: "enum",
        values: TOAST_KINDS,
        description: `Which in-app pop-up alert to change: ${popupAlertDescriptionList}.`,
      },
      on: {
        type: "enum",
        values: CHAT_HELPER_POPUP_ALERT_STATES,
        description: "Set to on to turn the pop-up alert on, or off to turn it off.",
      },
    },
    confirm: true,
  },
  {
    id: "open_room",
    title: "Open a chat room",
    description: `Switch to a chat room by slug. Only rooms the member has access to will open. Rooms: ${roomDescriptionList}.`,
    params: {
      room: {
        type: "enum",
        values: ROOM_SLUGS,
        description: "The room slug to open.",
      },
    },
    confirm: true,
  },
  {
    id: "open_settings",
    title: "Open a settings panel",
    description:
      "Open a chat settings panel: profile (Profile settings: name, picture, location, look), themes (Themes and colours picker), location (Location and time settings), notifications (Phone notifications), dm (DM settings), or install (Install on phone guide).",
    params: {
      panel: {
        type: "enum",
        values: SETTINGS_PANEL_IDS,
        description: "The settings panel to open.",
      },
    },
    confirm: true,
  },
  {
    id: "open_search",
    title: "Open chat search",
    description: "Open the in-app chat search pane so the member can search messages across their rooms.",
    params: {},
    confirm: true,
  },
  {
    id: "open_popout",
    title: "Pop out chat",
    description: "Open the current chat room, direct message, or page in a separate pop-out browser window.",
    params: {},
    confirm: true,
  },
  {
    id: "open_quick_switcher",
    title: "Open quick switcher",
    description: "Open the quick switcher dialog (same as Ctrl+K or Cmd+K) to jump to a room or direct message.",
    params: {},
    confirm: true,
  },
  {
    id: "open_page",
    title: "Open an info page",
    description: "Open a built-in page: faq (FAQ), webinar-calendar (Webinar calendar) or goal-grid (Goal Grid, the member's own grid: one big goal broken into 64 small steps).",
    params: {
      page: {
        type: "enum",
        values: PAGE_IDS,
        description: "The built-in page to open: faq, webinar-calendar or goal-grid.",
      },
    },
    confirm: true,
  },
  {
    id: "jump_to_latest",
    title: "Jump to latest messages",
    description: "Scroll the current chat room down to the newest messages.",
    params: {},
    confirm: true,
  },
] as const;

const CATALOG_BY_ID = new Map<string, HelperActionSpec>(
  CHAT_HELPER_CATALOG.map((spec) => [spec.id, spec]),
);

export const CHAT_HELPER_ACTION_IDS: readonly HelperActionId[] = CHAT_HELPER_CATALOG.map((spec) => spec.id);

export const OFFER_CHOICES_TOOL_NAME = "offer_choices";
export const HELPER_CHOICES_MIN = 2;
export const HELPER_CHOICES_MAX = 6;

export type HelperProposal<Id extends HelperActionId = HelperActionId> = {
  actionId: Id;
  params: HelperActionParamsById[Id];
  label: string;
};

export type HelperChoice<Id extends HelperActionId = HelperActionId> = {
  label: string;
  actionId: Id;
  params: HelperActionParamsById[Id];
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function stripEmDashes(text: string): string {
  return text.replace(/\s*\u2014\s*/g, ", ").replace(/\u2014/g, "-");
}

function viewLabel(id: ChatHelperViewId): string {
  return CHAT_HELPER_VIEWS.find((v) => v.id === id)?.label ?? id;
}

function themeLabel(id: ChatLook): string {
  return CHAT_HELPER_THEMES.find((t) => t.id === id)?.label ?? id;
}

function roomLabel(slug: ChatHelperRoomSlug): string {
  return CHAT_HELPER_ROOMS.find((r) => r.slug === slug)?.label ?? slug;
}

function settingsPanelLabel(panel: ChatHelperSettingsPanel): string {
  return CHAT_HELPER_SETTINGS_PANELS.find((p) => p.id === panel)?.label ?? panel;
}

function pageLabel(page: ChatHelperPageId): string {
  return CHAT_HELPER_PAGES.find((p) => p.id === page)?.label ?? page;
}

/** Where the member can change the text size themselves; closes every answer about it. */
const TEXT_SIZE_HINT = `You can change it any time in ${CHAT_TEXT_SIZE_WHERE}.`;

export function formatHelperActionLabel<Id extends HelperActionId>(
  actionId: Id,
  params: HelperActionParamsById[Id],
): string {
  switch (actionId) {
    case "open_view": {
      const view = (params as HelperActionParamsById["open_view"]).view;
      return `Open ${viewLabel(view)}`;
    }
    case "set_theme": {
      const theme = (params as HelperActionParamsById["set_theme"]).theme;
      return `Switch theme to ${themeLabel(theme)}`;
    }
    case "set_text_size": {
      const size = (params as HelperActionParamsById["set_text_size"]).size;
      const exact = parseChatTextSize(size);
      if (exact) return `Set text size to ${chatTextSizeLabel(exact)}`;
      return size === "bigger" ? "Make the text bigger" : "Make the text smaller";
    }
    case "set_popup_alert": {
      const { alert, on } = params as HelperActionParamsById["set_popup_alert"];
      if (alert === "mentions") {
        return `Turn ${on} pop-up alerts for mentions and DMs from other rooms`;
      }
      if (alert === "webinar") {
        return `Turn ${on} the pop-up alert for a webinar going live`;
      }
      if (alert === "superstar") {
        return `Turn ${on} pop-up alerts for Superstar Shorts`;
      }
      if (alert === "club") {
        return `Turn ${on} pop-up alerts for Booker Stock Club alerts`;
      }
      return `Turn ${on} pop-up alerts for ${alert}`;
    }
    case "open_room": {
      const room = (params as HelperActionParamsById["open_room"]).room;
      return `Open ${roomLabel(room)}`;
    }
    case "open_settings": {
      const panel = (params as HelperActionParamsById["open_settings"]).panel;
      return `Open ${settingsPanelLabel(panel)}`;
    }
    case "open_search":
      return "Open chat search";
    case "open_popout":
      return "Pop out current chat";
    case "open_quick_switcher":
      return "Open quick switcher";
    case "open_page": {
      const page = (params as HelperActionParamsById["open_page"]).page;
      return `Open ${pageLabel(page)}`;
    }
    case "jump_to_latest":
      return "Jump to latest messages";
  }
}

export function formatHelperDoneMessage<Id extends HelperActionId>(
  actionId: Id,
  params: HelperActionParamsById[Id],
): string {
  switch (actionId) {
    case "open_view": {
      const view = (params as HelperActionParamsById["open_view"]).view;
      if (view === "single") return "Done. You are now in Single chat.";
      return `Done. Opening ${viewLabel(view)}.`;
    }
    case "set_theme": {
      const theme = (params as HelperActionParamsById["set_theme"]).theme;
      return `Done. Your theme is now ${themeLabel(theme)}.`;
    }
    case "set_text_size": {
      const size = (params as HelperActionParamsById["set_text_size"]).size;
      const exact = parseChatTextSize(size);
      if (exact) return `Done. Your text size is now ${chatTextSizeLabel(exact)}. ${TEXT_SIZE_HINT}`;
      return `Done. The text is now ${size}. ${TEXT_SIZE_HINT}`;
    }
    case "set_popup_alert": {
      const { alert, on } = params as HelperActionParamsById["set_popup_alert"];
      if (alert === "mentions") {
        return `Done. Pop-up alerts for mentions and DMs from other rooms are now ${on}.`;
      }
      if (alert === "webinar") {
        return `Done. The pop-up alert for a webinar going live is now ${on}.`;
      }
      if (alert === "superstar") {
        return `Done. Pop-up alerts for Superstar Shorts are now ${on}.`;
      }
      if (alert === "club") {
        return `Done. Pop-up alerts for Booker Stock Club alerts are now ${on}.`;
      }
      return `Done. Pop-up alerts for ${alert} are now ${on}.`;
    }
    case "open_room": {
      const room = (params as HelperActionParamsById["open_room"]).room;
      return `Done. You are now in ${roomLabel(room)}.`;
    }
    case "open_settings": {
      const panel = (params as HelperActionParamsById["open_settings"]).panel;
      return `Done. Opened ${settingsPanelLabel(panel)}.`;
    }
    case "open_search":
      return "Done. Search is open.";
    case "open_popout":
      return "Done. Opened a pop-out window.";
    case "open_quick_switcher":
      return "Done. Quick switcher is open.";
    case "open_page": {
      const page = (params as HelperActionParamsById["open_page"]).page;
      return `Done. Opened ${pageLabel(page)}.`;
    }
    case "jump_to_latest":
      return "Done. Jumped to the latest messages.";
  }
}

export type HelperValidationResult =
  | { ok: true; proposal: HelperProposal }
  | { ok: false; reason: string };

export type HelperValidationOptions = {
  allowedRooms?: readonly string[];
  allowedPopupAlerts?: readonly ToastKind[];
};

/**
 * Validates an action id and params strictly against the catalog schema.
 * Rejects unknown action ids, missing required params, invalid enum/string values, and extra keys.
 * When `options.allowedRooms` is given, rejects `open_room` calls outside that list.
 */
export function validateHelperAction(
  actionId: unknown,
  rawParams: unknown,
  options?: HelperValidationOptions,
): HelperValidationResult {
  if (typeof actionId !== "string") return { ok: false, reason: "invalid_action_id" };
  const spec = CATALOG_BY_ID.get(actionId);
  if (!spec) return { ok: false, reason: "unknown_action_id" };

  const expectedKeys = Object.keys(spec.params);
  let inputObj: Record<string, unknown>;
  if (rawParams === undefined && expectedKeys.length === 0) {
    inputObj = {};
  } else if (isPlainObject(rawParams)) {
    inputObj = rawParams;
  } else {
    return { ok: false, reason: "invalid_params_type" };
  }

  const providedKeys = Object.keys(inputObj);
  for (const key of providedKeys) {
    if (!Object.prototype.hasOwnProperty.call(spec.params, key)) {
      return { ok: false, reason: `unexpected_param:${key}` };
    }
  }

  const cleanParams: Record<string, string> = {};
  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(inputObj, key)) {
      return { ok: false, reason: `missing_param:${key}` };
    }
    const schema = spec.params[key];
    const value = inputObj[key];
    if (typeof value !== "string") {
      return { ok: false, reason: `invalid_param_type:${key}` };
    }
    if (schema.type === "enum") {
      if (!schema.values.includes(value)) {
        return { ok: false, reason: `invalid_enum_value:${key}` };
      }
      cleanParams[key] = value;
    } else {
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > schema.maxLength) {
        return { ok: false, reason: `invalid_string_length:${key}` };
      }
      cleanParams[key] = trimmed;
    }
  }

  const typedId = spec.id;
  const typedParams = cleanParams as HelperActionParamsById[typeof typedId];
  if (typedId === "open_room" && options?.allowedRooms !== undefined) {
    const room = (typedParams as HelperActionParamsById["open_room"]).room;
    if (!options.allowedRooms.includes(room)) {
      return { ok: false, reason: "room_not_allowed" };
    }
  }
  if (typedId === "set_popup_alert" && options?.allowedPopupAlerts !== undefined) {
    const alert = (typedParams as HelperActionParamsById["set_popup_alert"]).alert;
    if (!options.allowedPopupAlerts.includes(alert)) {
      return { ok: false, reason: "popup_alert_not_allowed" };
    }
  }
  return {
    ok: true,
    proposal: {
      actionId: typedId,
      params: typedParams,
      label: formatHelperActionLabel(typedId, typedParams),
    },
  };
}

/**
 * Validates the input to the offer_choices tool. Drops invalid items, deduplicates identical
 * actions, builds each choice's label from formatHelperActionLabel (never from the model), and
 * returns 2 to 6 valid choices (or null if fewer than 2 remain).
 */
export function validateHelperChoices(
  rawInput: unknown,
  options?: HelperValidationOptions,
): HelperChoice[] | null {
  if (!isPlainObject(rawInput)) return null;
  const keys = Object.keys(rawInput);
  if (keys.length !== 1 || keys[0] !== "choices") return null;
  const list = rawInput.choices;
  if (!Array.isArray(list)) return null;

  const valid: HelperChoice[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const itemKeys = Object.keys(item);
    // Ignore any model-supplied label and reject unexpected keys; the server always builds the label.
    if (itemKeys.some((k) => k !== "actionId" && k !== "params" && k !== "label")) continue;
    const checked = validateHelperAction(item.actionId, item.params, options);
    if (!checked.ok) continue;
    const dedupeKey = `${checked.proposal.actionId}:${JSON.stringify(checked.proposal.params)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    valid.push({
      label: formatHelperActionLabel(checked.proposal.actionId, checked.proposal.params),
      actionId: checked.proposal.actionId,
      params: checked.proposal.params,
    });
    if (valid.length >= HELPER_CHOICES_MAX) break;
  }

  return valid.length >= HELPER_CHOICES_MIN ? valid : null;
}

/**
 * Renders the catalog plus offer_choices as Anthropic Messages API tools.
 * When `allowedRooms` is provided, `open_room` lists only rooms in that list (never `admins`),
 * and `open_room` is omitted entirely if the member has no accessible rooms.
 * When `allowedPopupAlerts` is provided, `set_popup_alert` lists only those alert kinds.
 */
export function buildHelperTools(
  allowedRooms?: readonly string[],
  allowedPopupAlerts?: readonly ToastKind[],
): Anthropic.Tool[] {
  const roomsForMember =
    allowedRooms === undefined
      ? CHAT_HELPER_ROOMS
      : CHAT_HELPER_ROOMS.filter((room) => allowedRooms.includes(room.slug));
  const popupAlertsForMember =
    allowedPopupAlerts === undefined
      ? TOAST_KINDS
      : TOAST_KINDS.filter((kind) => allowedPopupAlerts.includes(kind));

  const actionTools: Anthropic.Tool[] = [];
  for (const spec of CHAT_HELPER_CATALOG) {
    if (spec.id === "set_popup_alert") {
      if (popupAlertsForMember.length === 0) continue;
      const memberAlertList = formatPopupAlertDescriptionList(popupAlertsForMember);
      actionTools.push({
        name: spec.id,
        description: `Turn an in-app pop-up (toast) alert on or off while the chat app is open. Available alerts: ${memberAlertList}. These are in-app pop-ups only, different from phone notifications (use open_settings with panel notifications for phone notifications).`,
        input_schema: {
          type: "object",
          properties: {
            alert: {
              type: "string",
              enum: [...popupAlertsForMember],
              description: `Which in-app pop-up alert to change: ${memberAlertList}.`,
            },
            on: {
              type: "string",
              enum: [...CHAT_HELPER_POPUP_ALERT_STATES],
              description: spec.params.on.description,
            },
          },
          required: ["alert", "on"],
          additionalProperties: false,
        },
      });
      continue;
    }
    if (spec.id === "open_room") {
      if (roomsForMember.length === 0) continue;
      const memberRoomSlugs = roomsForMember.map((room) => room.slug);
      const memberRoomList = roomsForMember.map((room) => `${room.slug} (${room.label})`).join(", ");
      actionTools.push({
        name: spec.id,
        description: `Switch to a chat room by slug. Only rooms the member has access to will open. Rooms: ${memberRoomList}.`,
        input_schema: {
          type: "object",
          properties: {
            room: {
              type: "string",
              enum: [...memberRoomSlugs],
              description: spec.params.room.description,
            },
          },
          required: ["room"],
          additionalProperties: false,
        },
      });
      continue;
    }
    const properties: Record<string, Record<string, unknown>> = {};
    const required = Object.keys(spec.params);
    for (const [name, schema] of Object.entries(spec.params)) {
      properties[name] =
        schema.type === "enum"
          ? { type: "string", enum: [...schema.values], description: schema.description }
          : { type: "string", maxLength: schema.maxLength, description: schema.description };
    }
    actionTools.push({
      name: spec.id,
      description: spec.description,
      input_schema: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
    });
  }

  const offerChoicesTool: Anthropic.Tool = {
    name: OFFER_CHOICES_TOOL_NAME,
    description:
      "Offer the member 2 to 6 clickable option buttons when there are several good choices (for example, lighter themes or layout views). Each option maps to one catalog action.",
    input_schema: {
      type: "object",
      properties: {
        choices: {
          type: "array",
          minItems: HELPER_CHOICES_MIN,
          maxItems: HELPER_CHOICES_MAX,
          description: "Between 2 and 6 choices shown as buttons.",
          items: {
            type: "object",
            properties: {
              actionId: {
                type: "string",
                enum: actionTools.map((tool) => tool.name),
                description: "Catalog action id to run when the member clicks this button.",
              },
              params: {
                type: "object",
                description: "Parameters matching that catalog action's schema.",
              },
            },
            required: ["actionId", "params"],
            additionalProperties: false,
          },
        },
      },
      required: ["choices"],
      additionalProperties: false,
    },
  };

  return [...actionTools, offerChoicesTool];
}

export type HelperActionResult = {
  ok: boolean;
  message: string;
};

/**
 * A handler may answer with its own result instead of the usual yes/no. The Dual, Quad and Six
 * views do, so the line the member reads names the card it acted on (or says why it could not).
 */
type HelperHandled<T> = T | HelperActionResult;

export type HelperActionContext = {
  allowedRooms: readonly ChatRoom[];
  isPopout?: boolean;
  /** Returns true on phone-width screens where multi-pane views (dual, quad, six) do not fit. */
  isSmallScreen?: () => boolean;
  hasAccount?: boolean;
  hasMember?: boolean;
  showFaq?: boolean;
  /** False when this account may not open the Goal Grid (the server decided: canUseGoalGrid). */
  showGoalGrid?: boolean;
  canAccessSuperstar?: boolean;
  /** Dual, Quad and Six: the view on screen. Asking for it again is answered before anything else. */
  currentView?: ChatHelperViewId;
  /** Dual, Quad and Six: set while the member's rooms are not known yet. open_room answers with it and does nothing. */
  roomsNotReady?: string;
  /** Dual, Quad and Six: the offer's own wording when it must name a card before the member agrees. */
  describeAction?: (actionId: HelperActionId, params: unknown) => string | null;
  openView: (view: ChatHelperViewId, path: string) => HelperHandled<void>;
  setTheme: (look: ChatLook) => void;
  /** The text size on screen now; "bigger" and "smaller" step from it. */
  getTextSize: () => ChatTextSize;
  setTextSize: (size: ChatTextSize) => void;
  setPopupAlert: (alert: ToastKind, on: boolean) => Promise<boolean>;
  openRoom: (room: ChatRoom) => HelperHandled<void>;
  openSettings: (panel: ChatHelperSettingsPanel) => HelperHandled<boolean>;
  openSearch: () => HelperHandled<boolean>;
  openPopout: () => HelperHandled<"opened" | "already_popout" | "blocked" | "unavailable">;
  openQuickSwitcher: () => HelperHandled<boolean>;
  openPage: (page: ChatHelperPageId) => HelperHandled<boolean>;
  jumpToLatest: () => HelperHandled<boolean>;
};

function isOwnResult(value: unknown): value is HelperActionResult {
  return typeof value === "object" && value !== null;
}

/**
 * Single client-side executor mapping validated catalog actions to real chat UI handlers.
 * Always re-validates inputs and checks room/feature access before running anything.
 */
export async function runHelperAction(
  id: unknown,
  params: unknown,
  ctx: HelperActionContext,
): Promise<HelperActionResult> {
  const checked = validateHelperAction(id, params);
  if (!checked.ok) {
    return { ok: false, message: "That action is not available." };
  }
  const { actionId, params: validParams } = checked.proposal;

  switch (actionId) {
    case "open_view": {
      const view = (validParams as HelperActionParamsById["open_view"]).view;
      const spec = CHAT_HELPER_VIEWS.find((v) => v.id === view);
      if (!spec) return { ok: false, message: "That view is not available." };
      if (ctx.currentView === view) return { ok: true, message: `You are already in ${spec.label}.` };
      if (view !== "single" && (ctx.isPopout || ctx.isSmallScreen?.())) {
        return { ok: false, message: "That view needs a wider screen." };
      }
      const own = ctx.openView(view, spec.path);
      if (isOwnResult(own)) return own;
      return { ok: true, message: formatHelperDoneMessage("open_view", { view }) };
    }
    case "set_theme": {
      const theme = (validParams as HelperActionParamsById["set_theme"]).theme;
      ctx.setTheme(theme);
      return { ok: true, message: formatHelperDoneMessage("set_theme", { theme }) };
    }
    case "set_text_size": {
      const choice = (validParams as HelperActionParamsById["set_text_size"]).size;
      const now = ctx.getTextSize();
      const exact = parseChatTextSize(choice);
      const size = exact ?? stepChatTextSize(now, choice as ChatTextSizeStep);
      // One step past either end: nothing to change, and the answer says so.
      if (!size) {
        return { ok: true, message: `Your text is already at the ${choice === "bigger" ? "largest" : "smallest"} size. ${TEXT_SIZE_HINT}` };
      }
      if (size === now) {
        return { ok: true, message: `Your text size is already ${chatTextSizeLabel(size)}. ${TEXT_SIZE_HINT}` };
      }
      ctx.setTextSize(size);
      return { ok: true, message: formatHelperDoneMessage("set_text_size", { size }) };
    }
    case "set_popup_alert": {
      const { alert, on } = validParams as HelperActionParamsById["set_popup_alert"];
      if (ctx.hasAccount !== true) {
        return { ok: false, message: "Sign in to manage pop-up alerts." };
      }
      if (alert === "superstar" && ctx.canAccessSuperstar !== true) {
        return { ok: false, message: "That pop-up alert is not available for this account." };
      }
      // Stock Club alerts are only for members who can open the Stock Club room.
      if (alert === "club" && ctx.roomsNotReady) return { ok: false, message: ctx.roomsNotReady };
      if (alert === "club" && !ctx.allowedRooms.includes("club")) {
        return { ok: false, message: "That pop-up alert is not available for this account." };
      }
      try {
        const saved = await ctx.setPopupAlert(alert, on === "on");
        if (!saved) {
          return { ok: false, message: "I could not change that setting. Please try again." };
        }
        return { ok: true, message: formatHelperDoneMessage("set_popup_alert", { alert, on }) };
      } catch {
        return { ok: false, message: "I could not change that setting. Please try again." };
      }
    }
    case "open_room": {
      const room = (validParams as HelperActionParamsById["open_room"]).room;
      if (ctx.roomsNotReady) return { ok: false, message: ctx.roomsNotReady };
      if (!ctx.allowedRooms.includes(room)) {
        return { ok: false, message: `You do not have access to ${roomLabel(room)}.` };
      }
      const own = ctx.openRoom(room);
      if (isOwnResult(own)) return own;
      return { ok: true, message: formatHelperDoneMessage("open_room", { room }) };
    }
    case "open_settings": {
      const panel = (validParams as HelperActionParamsById["open_settings"]).panel;
      if (panel === "notifications" && ctx.hasAccount === false) {
        return { ok: false, message: "Sign in to manage phone notifications." };
      }
      if ((panel === "dm" || panel === "location") && ctx.hasMember === false) {
        return { ok: false, message: "Link your member name first to open those settings." };
      }
      const opened = ctx.openSettings(panel);
      if (isOwnResult(opened)) return opened;
      if (!opened) return { ok: false, message: `Could not open ${settingsPanelLabel(panel)} right now.` };
      return { ok: true, message: formatHelperDoneMessage("open_settings", { panel }) };
    }
    case "open_search": {
      const opened = ctx.openSearch();
      if (isOwnResult(opened)) return opened;
      if (!opened) return { ok: false, message: "Search is not available in this view." };
      return { ok: true, message: formatHelperDoneMessage("open_search", {}) };
    }
    case "open_popout": {
      if (ctx.isPopout) {
        return { ok: false, message: "This chat is already in a pop-out window." };
      }
      const outcome = ctx.openPopout();
      if (isOwnResult(outcome)) return outcome;
      if (outcome === "already_popout") {
        return { ok: false, message: "This chat is already in a pop-out window." };
      }
      if (outcome === "blocked") {
        return { ok: false, message: "Your browser blocked the pop-out window. Allow popups and try again." };
      }
      if (outcome !== "opened") {
        return { ok: false, message: "Pop-out is not available right now." };
      }
      return { ok: true, message: formatHelperDoneMessage("open_popout", {}) };
    }
    case "open_quick_switcher": {
      const opened = ctx.openQuickSwitcher();
      if (isOwnResult(opened)) return opened;
      if (!opened) return { ok: false, message: "Quick switcher is not available right now." };
      return { ok: true, message: formatHelperDoneMessage("open_quick_switcher", {}) };
    }
    case "open_page": {
      const page = (validParams as HelperActionParamsById["open_page"]).page;
      if (page === "faq" && ctx.showFaq === false) {
        return { ok: false, message: "The FAQ page is not available for this account." };
      }
      if (page === "goal-grid" && ctx.showGoalGrid === false) {
        return { ok: false, message: "The Goal Grid is not available for this account." };
      }
      const opened = ctx.openPage(page);
      if (isOwnResult(opened)) return opened;
      if (!opened) return { ok: false, message: `Could not open ${pageLabel(page)} right now.` };
      return { ok: true, message: formatHelperDoneMessage("open_page", { page }) };
    }
    case "jump_to_latest": {
      const jumped = ctx.jumpToLatest();
      if (isOwnResult(jumped)) return jumped;
      if (!jumped) return { ok: false, message: "Could not jump to the latest messages right now." };
      return { ok: true, message: formatHelperDoneMessage("jump_to_latest", {}) };
    }
  }
}
