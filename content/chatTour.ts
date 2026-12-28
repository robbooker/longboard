const steps = [
  { id: "welcome", screen: "any", title: "Welcome", text: "Welcome to the Booker App. Want a one-minute tour?" },
  { id: "find", screen: "list", title: "Find", text: "Find a room or a person, or type a question for Booker Bot." },
  { id: "rooms", screen: "list", title: "Your rooms", text: "Rooms are grouped by membership. Tap a heading to fold or open a group." },
  { id: "conversation", screen: "room", title: "The conversation", text: "Read the room here. Scroll up for earlier messages." },
  { id: "writing", screen: "room", title: "Writing", text: "Type @ to mention someone. Use Reply to keep a conversation together." },
  { id: "bell", screen: "room", title: "The bell", text: "Find mentions and replies here." },
  { id: "live", screen: "list", title: "Live video", text: "Open {label} in this group. When a webinar is live, the video appears at the top." },
  { id: "bot", screen: "room", title: "Booker Bot", text: "Ask Booker Bot anything about the Booker App." },
  { id: "settings", screen: "room", title: "Make it yours", text: "Change the look and text size in Profile settings. Choose Phone notifications for alerts." },
  { id: "more", screen: "list", title: "More memberships", text: "See what else you can join." },
  { id: "done", screen: "any", title: "Done", text: "That's the tour. You can take it again any time by typing “tour” in Find above your rooms." },
] as const;

export type StepId = typeof steps[number]["id"];
const phoneOrder: StepId[] = ["welcome", "find", "rooms", "live", "more", "bell", "settings", "conversation", "writing", "bot", "done"];

export function tourSteps(has: (id: StepId) => boolean, phone: boolean, automatic = true, webinar = "") {
  const order = phone ? phoneOrder.map(id => steps.find(step => step.id === id)!) : steps;
  return order.filter(step => step.screen === "any" || has(step.id)).map(step => ({
    ...step,
    text: step.id === "welcome" && !automatic ? "A one-minute tour of the Booker App."
      : step.id === "live" ? step.text.replace("{label}", webinar)
      : step.id === "find" && !has("bot") ? "Type a room or a person, or search messages." : step.text,
  }));
}

// On a phone these two buttons move to the list bar.
export function stepScreen(step: ReturnType<typeof tourSteps>[number], phone: boolean) {
  return phone && (step.id === "bell" || step.id === "settings") ? "list" : step.screen;
}
