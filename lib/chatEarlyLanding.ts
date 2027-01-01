// Static source. The id is an escaped HTML attribute, never script text.
// Watch the pane while the composer parses. A reader's own scroll ends placement;
// the browser's own adjustments (a late font, the keyboard closing) do not.
export const CHAT_EARLY_LANDING_SCRIPT = `(function(){
var n=document.currentScript.previousElementSibling,id=n.dataset.landing;
if(!id||location.hash.indexOf("#chat-message-")===0)return;
var row=id==="newest"?null:document.getElementById("chat-message-"+id);
if(id!=="newest"&&(!row||!n.contains(row)))return;
var top,touched=false,kinds=["wheel","touchmove","pointerdown","keydown"],observer=new ResizeObserver(place);
function touch(){touched=true}
function moved(){return touched&&top!=null&&Math.abs(n.scrollTop-top)>2}
function stop(){observer.disconnect();kinds.forEach(function(k){n.removeEventListener(k,touch)})}
function place(){
 if(moved()){stop();return}
 if(!n.clientHeight)return;
 if(row)n.scrollTop+=row.getBoundingClientRect().top-n.getBoundingClientRect().top;
 else n.scrollTop=n.scrollHeight;
 top=n.scrollTop;
 n.dataset.placed="";
}
kinds.forEach(function(k){n.addEventListener(k,touch,{passive:true})});
n.takeLanding=function(){stop();delete n.takeLanding;return moved()};
observer.observe(n);
place()
})()`;

export function tookEarlyScroll(node: (HTMLElement & { takeLanding?: () => boolean }) | null) {
  return node?.takeLanding?.() ?? false;
}
