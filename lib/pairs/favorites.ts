export const groups = ["Stocks", "Funds", "Currencies", "Crypto", "Mixed"] as const;
function pair(
  id: string,
  a: string,
  b: string,
  first: string,
  second: string,
  group: (typeof groups)[number],
  invertB?: boolean,
) {
  return { id, a, b, first, second, group, invertB };
}
export const favorites = [
  pair("nvda-tsla", "NVDA", "TSLA", "NVIDIA", "Tesla", "Stocks"),
  pair("nvda-btc", "NVDA", "X:BTCUSD", "NVIDIA", "Bitcoin", "Mixed"),
  pair(
    "aud-cad",
    "C:AUDUSD",
    "C:USDCAD",
    "Australian dollar (in US dollars)",
    "Canadian dollar (in US dollars)",
    "Currencies",
    true,
  ),
  pair("eth-btc", "X:ETHUSD", "X:BTCUSD", "Ethereum", "Bitcoin", "Crypto"),
  pair("xom-xle", "XOM", "XLE", "Exxon", "Energy fund", "Mixed"),
  pair("xom-cvx", "XOM", "CVX", "Exxon", "Chevron", "Stocks"),
  pair("amd-nvda", "AMD", "NVDA", "AMD", "NVIDIA", "Stocks"),
  pair("gld-slv", "GLD", "SLV", "Gold", "Silver", "Funds"),
  pair("ko-pep", "KO", "PEP", "Coca-Cola", "PepsiCo", "Stocks"),
  pair("v-ma", "V", "MA", "Visa", "Mastercard", "Stocks"),
  pair("hd-low", "HD", "LOW", "Home Depot", "Lowe’s", "Stocks"),
  pair("jpm-bac", "JPM", "BAC", "JPMorgan Chase", "Bank of America", "Stocks"),
  pair("gm-f", "GM", "F", "General Motors", "Ford", "Stocks"),
  pair("spy-qqq", "SPY", "QQQ", "S&P 500", "Nasdaq 100", "Funds"),
  pair("qqq-smh", "QQQ", "SMH", "Nasdaq 100", "Chip makers fund", "Funds"),
  pair("coin-btc", "COIN", "X:BTCUSD", "Coinbase", "Bitcoin", "Mixed"),
  pair("mstr-btc", "MSTR", "X:BTCUSD", "Strategy", "Bitcoin", "Mixed"),
  pair("kmi-mlpx", "KMI", "MLPX", "Kinder Morgan", "Pipeline fund", "Mixed"),
  pair("eur-gbp", "C:EURJPY", "C:GBPJPY", "Euro in yen", "British pound in yen", "Currencies"),
  pair("sol-xrp", "X:SOLUSD", "X:XRPUSD", "Solana", "XRP", "Crypto"),
];
