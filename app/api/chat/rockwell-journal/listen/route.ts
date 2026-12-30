import {NextRequest} from "next/server";
import {transcribeVoice} from "@/lib/chatTranscription";
import {journalRoute,table,json,pages,type DB} from "@/lib/rockwell/server";
import {readTrade,type Symbols} from "@/lib/rockwell/readTrade";
import {marketCheck} from "@/lib/rockwell/market";

export const maxDuration = 120;

async function dictionary(db: DB): Promise<Symbols> {
  const rows = await pages<Symbols[number]>((from,to) => db.from(table)
    .select("symbol,company").is("deleted_at",null).order("id",{ascending:false}).range(from,to));
  const known = new Map<string,string|null>();
  for (const t of rows) {
    if (!known.get(t.symbol)) known.set(t.symbol,t.company);
  }
  return Array.from(known,([symbol,company]) => ({symbol,company}));
}

async function input(req: NextRequest) {
  if (req.headers.get("content-type")?.includes("application/json")) {
    const body = await req.json();
    return {file:null, prior:body.words ?? "", text:body.text};
  }
  const form = await req.formData();
  return {file:form.get("file"), prior:form.get("words") ?? "", text:form.get("text") ?? ""};
}

export function POST(req: NextRequest) {
  return journalRoute(req,true,async ({db}) => {
    if (Number(req.headers.get("content-length")) > 8200000) return json({error:"Recording too long."},413);
    const draft = await input(req).catch(() => null);
    if (!draft || typeof draft.prior !== "string" || typeof draft.text !== "string") {
      return json({error:"Check the words."},400);
    }
    const {file,prior} = draft;
    let text = draft.text;
    const symbols = await dictionary(db);
    if (file instanceof Blob) {
      const type = file.type.split(";")[0];
      if (!file.size || file.size > 8000000 || !/^audio\/(webm|mp4|ogg|wav|mpeg)$/.test(type)) {
        return json({error:"Try a shorter recording or type instead."},400);
      }
      const hint = "Stock options plan, cash-secured puts, covered calls. " + symbols.map(t => [t.symbol,t.company].join(" ")).join(", ");
      const bytes = new Uint8Array(await file.arrayBuffer());
      text = await transcribeVoice(bytes,fetch,{type,name:"voice."+type.slice(6)},hint.slice(0,3000)).catch(() => "");
      if (text === "No speech could be recognized.") text = "";
    }
    const words = [prior,text].filter(Boolean).join("\n");
    if (!text.trim() || words.length > 32000) return json({error:"Try again with a short description."},422);
    try {
      const {trades} = await readTrade({words,symbols});
      return json({words,trades:await Promise.all(trades.map(async t => ({...t,market:await marketCheck(t)})))});
    } catch {
      return json({words,trades:[],error:"I couldn't fill it in. Check the words and enter the fields below."});
    }
  });
}
