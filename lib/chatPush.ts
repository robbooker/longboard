import { canUseLiveChart } from "@/lib/liveChart/access";
import { chartPage, linkedChart } from "@/lib/liveChart/link";
import { chatPushNotification, fitPushPayload } from "@/lib/chatPushPreview";
import { pushIconKeyForRoom } from "@/lib/chatPushIcons";
import webpush from "web-push";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { stageNoticePush } from "@/lib/chatStageNotify";
export type ChatPushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
/** Provider-owned HTTPS destinations only: no arbitrary URLs, ports or credentials. */
export function validPushEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const u = new URL(value);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      !u.hash &&
      ((u.hostname === "fcm.googleapis.com" && u.pathname.startsWith("/fcm/send/")) ||
        (u.hostname === "updates.push.services.mozilla.com" && u.pathname.startsWith("/wpush/")) ||
        (u.hostname === "web.push.apple.com" && u.pathname.startsWith("/")) ||
        // Microsoft Edge on Windows: the Windows push service, e.g. wns2-bl2p.notify.windows.com/w/?token=…
        (/^[a-z0-9-]+\.notify\.windows\.com$/.test(u.hostname) && u.pathname === "/w/"))
    );
  } catch {
    return false;
  }
}
export function parsePushSubscription(value: unknown): ChatPushSubscription | null {
  if (!value || typeof value !== "object") return null;
  const s = value as ChatPushSubscription;
  if (
    !validPushEndpoint(s.endpoint) ||
    !s.keys ||
    typeof s.keys.p256dh !== "string" ||
    typeof s.keys.auth !== "string"
  )
    return null;
  if (
    !/^[A-Za-z0-9_-]{87}$/.test(s.keys.p256dh) ||
    Buffer.from(s.keys.p256dh, "base64url").length !== 65 ||
    Buffer.from(s.keys.p256dh, "base64url")[0] !== 4 ||
    !/^[A-Za-z0-9_-]{22}$/.test(s.keys.auth)
  )
    return null;
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}
export function pushConfiguration() {
  const publicKey = process.env.CHAT_PUSH_PUBLIC_KEY;
  const privateKey = process.env.CHAT_PUSH_PRIVATE_KEY;
  const subject = process.env.CHAT_PUSH_SUBJECT;
  return publicKey && privateKey && subject && /^(mailto:|https:\/\/)/.test(subject)
    ? { publicKey, privateKey, subject }
    : null;
}
export async function sendChatPush(
  subscription: ChatPushSubscription,
  payload: { title: string; body: string; url: string; tag: string; icon?: string },
) {
  const config = pushConfiguration();
  if (!config || !parsePushSubscription(subscription)) throw new Error("push_not_configured");
  // web-push makes one HTTPS request; it does not follow redirects.
  // Push services reject payloads over ~4 KB once encrypted; keep the JSON well under that.
  return webpush.sendNotification(subscription, JSON.stringify(fitPushPayload(payload)), {
    vapidDetails: config,
    TTL: 300,
    urgency: "normal",
    timeout: 8000,
  });
}
function roomFromChatUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url.startsWith("/chat?")) return null;
  try {
    const parsed = new URL(url, "https://chat.invalid");
    return parsed.pathname === "/chat" ? parsed.searchParams.get("room") : null;
  } catch {
    return null;
  }
}
function threadFromChatUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url.startsWith("/chat?")) return null;
  try {
    const parsed = new URL(url, "https://chat.invalid");
    const thread = parsed.pathname === "/chat" ? parsed.searchParams.get("thread") : null;
    return thread && /^[0-9a-f-]{36}$/i.test(thread) ? thread : null;
  } catch {
    return null;
  }
}
/** Per-device jobs prevent retrying successful devices when another provider fails.
 * GAINERS-PUSH: one Gainers post queues a job per opted-in device, so several lanes deliver at
 * once (each claim is its own leased row) to reach every device well inside the 5-minute window. */
export const PUSH_LANES=6,PUSH_JOBS_PER_RUN=120;
export async function processChatPushJobs(){
 if(!pushConfiguration())return {processed:0};const db=createChatAdminClient();if(!db)throw new Error('push_unavailable');
 const start=Date.now();let processed=0;
 const lane=async()=>{
 while(processed<PUSH_JOBS_PER_RUN&&Date.now()-start<35000){const worker=randomUUID();const claim=await db.rpc('claim_chat_push_job',{worker});if(claim.error)throw new Error('push_claim_failed');if(!claim.data)break;
 processed++;
 const job=claim.data as {id:string;subscription:ChatPushSubscription;url:string};let outcome='retry';
 try{
 // Re-read device preference and current access immediately before delivery, after claiming.
 const prepared=await db.rpc('prepare_chat_push_job',{job_id:job.id,worker});
 if(prepared.error)throw new Error('push_prepare_failed');
 if(!prepared.data){outcome='discard';}else{
 const delivery=prepared.data as {subscription:ChatPushSubscription;url:string;preview:string;sender?:string;body?:string;kind:string;room?:string;category?:string;hasAttachments?:boolean;pick?:unknown;sourceId?:string};
 if (delivery.kind === "chart") {
   const { chart, access } = prepared.data;
   const page = chartPage(chart?.symbol, 2);
   if (!chart?.account || !linkedChart(page) || !Number.isFinite(chart.price) || chart.price <= 0 ||
       !canUseLiveChart({ user: { id: chart.account }, access })) {
     outcome = "discard";
   } else {
     const price = chart.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
     await sendChatPush(delivery.subscription, {
       title: "Chart alert", body: `${chart.symbol} reached $${price}`,
       url: `/chat?page=${page}`, tag: `chat-${job.id}`,
     });
     outcome = "sent";
   }
 } else {
 // #503: a room's "live now" notice says so and opens the stage link, whatever the preview setting (it quotes nobody).
 const live=delivery.kind==='room'?stageNoticePush(delivery.url,Date.now()):null;
 const room=delivery.kind==='room'?(delivery.room||roomFromChatUrl(delivery.url)):delivery.kind==='gainers'?'gainers':delivery.kind==='club_pick'?'club':null;
 const icon=pushIconKeyForRoom(room);
 const pickId=delivery.kind==='club_pick'?((typeof delivery.sourceId==='string'&&delivery.sourceId)||threadFromChatUrl(delivery.url)):null;
 const tag=pickId?`club-pick-${pickId}`:`chat-${job.id}`;
 await sendChatPush(delivery.subscription,{...(live??{...chatPushNotification(delivery),url:delivery.url}),tag,...(icon?{icon}:{})});outcome='sent';}}
 }catch(error){const status=(error as {statusCode?:number}).statusCode;if(status===404||status===410)outcome='expired';else if(status&&status>=400&&status<500&&status!==429)outcome='discard';}
 const finished=await db.rpc('finish_chat_push_job',{job_id:job.id,worker,outcome});if(finished.error)throw new Error('push_finish_failed');
 }};
 const lanes=await Promise.allSettled(Array.from({length:PUSH_LANES},lane));
 const failed=lanes.find(r=>r.status==='rejected');if(failed)throw (failed as PromiseRejectedResult).reason;
 return {processed};
}
export const PUSH_KICK_MAX_ROUNDS = 5;
export const PUSH_KICK_MAX_MS = 20_000;
/**
 * Drains pending push jobs in bounded rounds (at most 5 rounds or 20 seconds, whichever comes
 * first), stopping early once a round finishes fewer than PUSH_JOBS_PER_RUN jobs (no jobs left).
 * Errors are swallowed and logged without personal data; the cron retries the durable outbox.
 */
export async function drainChatPushJobs(
  run: () => Promise<{ processed: number }> = processChatPushJobs,
  now: () => number = Date.now,
): Promise<{ rounds: number; processed: number }> {
  const start = now();
  let rounds = 0;
  let processed = 0;
  try {
    while (rounds < PUSH_KICK_MAX_ROUNDS && now() - start < PUSH_KICK_MAX_MS) {
      rounds++;
      const result = await run();
      const count = typeof result?.processed === "number" ? result.processed : 0;
      processed += count;
      if (count < PUSH_JOBS_PER_RUN) break;
    }
  } catch {
    console.info("[chat-push] kick-failed");
  }
  return { rounds, processed };
}
/** Kicks push delivery after the response is sent (never fails or delays the caller). */
export function kickChatPushAfterResponse(): void {
  const run = async () => {
    await drainChatPushJobs();
  };
  try {
    after(run);
  } catch {
    void run();
  }
}
