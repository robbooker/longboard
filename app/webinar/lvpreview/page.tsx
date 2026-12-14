"use client";
import GainersRowLevels from "@/components/chat/ChatGainersRowLevels";
const data = { ok: true, ticker: "CNEY", price: 2.27, asOf: "2026-12-14T02:41:46Z",
  above: [{ kind: "missed", price: 2.9833, label: "Missed pivot · Oct 25", pct: 31.4 }, { kind: "missed", price: 13.8275, label: "Missed pivot · Jan 25", pct: 509.1 }],
  below: [{ kind: "sma200", price: 2.2386, label: "200 SMA (2 min)", pct: -1.4 }, { kind: "cmp", price: 0.466, label: "Monthly pivot", pct: -79.5 }] };
const one = { ...data, above: [data.above[0]], below: [] };
export default function P() {
  const S = (d: unknown) => ({ status: "ready", data: d }) as never;
  return (<div style={{ background: "#fff", padding: 16, maxWidth: 720 }}>
    <GainersRowLevels sym="CNEY" state={S(data)} />
    <hr /><GainersRowLevels sym="CNEY" state={S(one)} />
    <hr /><GainersRowLevels sym="CNEY" state={undefined as never} />
    <hr /><div style={{ maxWidth: 340 }}><GainersRowLevels sym="CNEY" state={S(data)} phone /></div>
  </div>);
}
