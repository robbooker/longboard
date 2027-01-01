// Static source. The id is an escaped HTML attribute, never script text.
// Watch the pane while the composer parses. A reader's own scroll ends placement.
export const CHAT_EARLY_LANDING_SCRIPT = `(function(){
var n=document.currentScript.previousElementSibling,id=n.dataset.landing;
if(!id||location.hash.indexOf("#chat-message-")===0)return;
var row=id==="newest"?null:document.getElementById("chat-message-"+id);
if(id!=="newest"&&(!row||!n.contains(row)))return;
var top,observer=new ResizeObserver(place);
function moved(){return top!=null&&Math.abs(n.scrollTop-top)>2}
function place(){
 if(moved()){observer.disconnect();return}
 if(!n.clientHeight)return;
 if(row)n.scrollTop+=row.getBoundingClientRect().top-n.getBoundingClientRect().top;
 else n.scrollTop=n.scrollHeight;
 top=n.scrollTop;
 n.dataset.placed="";
}
n.takeLanding=function(){observer.disconnect();delete n.takeLanding;return moved()};
observer.observe(n);
place()
})()`;

export function tookEarlyScroll(node: (HTMLElement & { takeLanding?: () => boolean }) | null) {
  return node?.takeLanding?.() ?? false;
}
