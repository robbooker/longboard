import {useEffect,useRef,useState} from "react";
import {recordingTimer} from "@/lib/rockwell/voice";
import s from "./Journal.module.css";

export function Icon(){
  return <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v4"/></svg>;
}

export default function Mic({send,refused,active,stopFromPanel}:{stopFromPanel:{current:(()=>void)|null};send:(b:Blob)=>void;refused:()=>void;active:(v:boolean)=>void}){
  const [meter,set]=useState<{seconds:number;level:number;quiet:number}|null>(null);
  const stop=useRef<((submit:boolean)=>void)|null>(null);
  const clock=useRef<ReturnType<typeof recordingTimer>|null>(null);
  useEffect(()=>{
    const cancel=()=>stop.current?.(false);
    stopFromPanel.current=()=>stop.current?.(true);
    window.addEventListener("pagehide",cancel);
    return ()=>{stopFromPanel.current=null;window.removeEventListener("pagehide",cancel);cancel();};
  },[stopFromPanel]);
  async function start(){
    if(stop.current) return;
    let stream:MediaStream|undefined,context:AudioContext|undefined,rec:MediaRecorder|undefined;
    let timer=0,cancelled=false;
    const release=()=>{
      clearInterval(timer);
      stream?.getTracks().forEach(t=>t.stop());
      void context?.close().catch(()=>{});
    };
    stop.current=(submit)=>{
      cancelled=!submit||!rec;
      stop.current=null;
      try {
        if(rec?.state==="recording") rec.stop();
      } finally {
        release();
      }
      active(false);
      set(null);
    };
    active(true);
    try{
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(cancelled){release();return;}
      const chunks:Blob[]=[];
      const type=["audio/webm;codecs=opus","audio/mp4","audio/ogg"].find(t=>MediaRecorder.isTypeSupported?.(t));
      rec=new MediaRecorder(stream,{...(type?{mimeType:type}:{}),audioBitsPerSecond:64000});
      rec.ondataavailable=e=>chunks.push(e.data);
      rec.onstop=()=>{
        if(stop.current && rec?.state==="inactive") stop.current(true);
        if(!cancelled)send(new Blob(chunks,{type:rec!.mimeType||type||"audio/webm"}));
      };
      rec.onerror=()=>{stop.current?.(false);refused();};
      context=new AudioContext();
      void context.resume();
      const analyser=context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const buffer=new Uint8Array(analyser.fftSize);
      rec.start();
      const elapsed=recordingTimer(performance.now());
      clock.current=elapsed;
      set({seconds:0,level:0,quiet:0});
      timer=window.setInterval(()=>{
        analyser.getByteTimeDomainData(buffer);
        const level=Math.sqrt(buffer.reduce((n,b)=>n+(b-128)**2,0)/buffer.length)/128;
        const sample=elapsed.sample(performance.now(),level);
        if(sample.stop) stop.current?.(true);
        else set(sample);
      },60);
    } catch {if(!cancelled){stop.current?.(false);refused();}}
  }
  return <div className={s.capture}>
    <p>Say the stock, the strike, when it expires and what it pays. If you sold a call on shares you own, say “call”.</p>
    <button className={s.mic} aria-label={meter?"Stop recording":"Start recording"} onClick={()=>meter?stop.current?.(true):void start()}>
      <svg className={s.ring} viewBox="0 0 100 100" aria-hidden>
        <circle cx="50" cy="50" r="44" fill="none" stroke="var(--chat-palm)" strokeWidth={3+Math.min(8,(meter?.level??0)*55)}
          pathLength="1" strokeDasharray="1" strokeDashoffset={meter?.quiet??0}/>
      </svg>
      <Icon/>{meter&&<span>{meter.seconds}s</span>}
    </button>
    {meter&&<div>Tap to stop {meter.quiet>.15&&<button onClick={()=>{clock.current?.keepTalking();}}>Keep talking</button>}</div>}
  </div>;
}
