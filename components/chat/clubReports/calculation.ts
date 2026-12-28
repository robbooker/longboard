type Range = { min: number; max: number; start: number };
export type Inputs = {
  sharesM: number;
  price: number;
  netDebtM: number;
  ebitdaM: number;
  proceeds: Range;
  deductions: Range;
};

export function calculate(
  { sharesM, price, netDebtM, ebitdaM }: Inputs,
  proceeds: number,
  deductions: number,
) {
  const net = proceeds - deductions;
  const debt = netDebtM - net;
  const market = sharesM * price;
  return {
    debt,
    multiple: (market + debt) / ebitdaM,
    perShare: Math.max(0, net) / sharesM,
    share: net / market,
  };
}
