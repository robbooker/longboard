const paths: Record<string, string> = {
  Single: "M3 3h18v18H3z",
  Dual: "M3 3h18v18H3zM12 3v18",
  Quad: "M3 3h18v18H3zM12 3v18M3 12h18",
  Six: "M3 3h18v18H3zM9 3v18M15 3v18M3 12h18",
  chat: "M3 4h18v13H9l-5 4v-4H3Z",
  main: "M2 11 12 2l10 9M5 9v12h14V9M10 21v-7h4v7",
  club: "M2 21a7 7 0 0 1 14 0M9 4a4 4 0 1 0 .01 8A4 4 0 0 0 9 4M16 5a4 4 0 0 1 0 7m1 3q5 0 5 6",
  "bsc-inner-circle": "M12 2a10 10 0 1 0 .01 0M12 7a5 5 0 1 0 .01 0",
  shortscout: "m12 2 3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1Z",
  gainers: "M2 18 10 10l4 4 8-9m-7 0h7v7",
  developers: "m8 5-7 7 7 7m8-14 7 7-7 7",
  video: "M3 5h11q2 0 2 2v10q0 2-2 2H3q-2 0-2-2V7q0-2 2-2Zm13 5 6-4v12l-6-4",
  rockwell: "M1 20 9 5l5 9 3-5 6 11Z",
  "ai-insights": "m10 2 2 7 7 2-7 2-2 7-2-7-7-2 7-2Zm9 14v6m-3-3h6",
  announcements: "M3 9h5l12-6v18L8 15H3ZM8 9v6m-4 0 2 6h4l-2-6",
  recordings: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM10 8l6 4-6 4Z",
  "lb-review": "M3 3v18h18M7 16v-4m5 4V6m5 10V9",
  "runner-watch": "M2 12h5l3-8 4 16 3-8h5",
  "ic-chat": "M3 6l6 6 4-4 8 9m-7 0h7v-7",
  "sol-alerts": "M3 12h4l3-8 4 16 3-8h4",
  "options-alerts": "M2 12h4m1-6h10v12H7zM18 12h4M12 2v4m0 12v4",
  "short-selling-news": "M3 4h15v16H5a2 2 0 0 1-2-2ZM18 9h4v9q0 2-2 2h-2M7 8h7m-7 4h7m-7 4h4",
  "whats-new": "M12 2v5m0 10v5M2 12h5m10 0h5M5 5l3 3m8 8 3 3M5 19l3-3m8-8 3-3",
  admins: "M4 10h16v11H4ZM7 10V7a5 5 0 0 1 10 0v3m-5 4v3",
  mgmt: "M2 7h20v14H2ZM8 7V3h8v4M2 12h20m-10-1v3",
  social: "M2 4h15v11H8l-4 4v-4H2Zm18 4h2v11h-3v3l-4-3h-4",
  menu: "M3 6h18M3 12h18M3 18h18",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  edit: "m4 16 13-13 4 4L8 20l-5 1Z",
};
export default function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d={
          paths[name] ??
          paths[name.split("-").at(-1) ?? ""] ??
          (name.includes("webinar") ? paths.video : name.includes("gainers") ? paths.gainers : paths.chat)
        }
      />
    </svg>
  );
}
