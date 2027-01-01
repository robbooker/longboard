/** Directory labels only. Never pass these keys to a grant endpoint. */
export const TAG_PRODUCTS = ["longboard-boardroom", "ss-mastermind"] as const;
export const PRODUCT_LABELS: Record<string, string> = {
  "booker-stock-club": "Booker Stock Club",
  "bsc-inner-circle": "BSC Inner Circle",
  ic: "IC Short Sellers",
  rockwell: "Rockwell Team",
  "public-webinar": "Public Webinar",
  "longboard-boardroom": "Longboard Boardroom",
  "ss-mastermind": "SS Mastermind",
};
