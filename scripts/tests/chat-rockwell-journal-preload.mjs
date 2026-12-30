// Synthetic providers for the local fixture server only.
const real=globalThis.fetch;
const words="AAAA 85 put expires 2099-12-31 pays 2.70";
globalThis.fetch=async(input,init)=>{
  const url=String(input?.url??input);
  if(url.startsWith("https://api.openai.com/"))return Response.json({text:words});
  if(url.startsWith("https://api.anthropic.com/")){
    const trade={symbol:"AAAA",side:"put",company:null,strike:85,expiration:"2099-12-31",premium:2.7,
      contracts:null,roi_percent:null,earnings_trade:null,notes:"Sample notes.",
      missing:["company","contracts","earnings_trade","roi_percent"],unsure:[{field:"premium",reason:"Check the cents."}],
      evidence:{strike:"85",expiration:"2099-12-31",premium:"2.70",contracts:null,roi_percent:null}};
    return Response.json({id:"msg_test",type:"message",role:"assistant",model:"claude-opus-5-6",
      content:[{type:"text",text:JSON.stringify({trades:[trade]})}],stop_reason:"end_turn",stop_sequence:null,
      usage:{input_tokens:1,output_tokens:1}});
  }
  if(url.startsWith("https://api.polygon.io/")){
    if(url.includes("stocks/tickers"))return Response.json({tickers:[{ticker:"AAAA",lastTrade:{p:90,t:Date.now()*1e6}}]});
    if(url.includes("reference/options"))return Response.json({results:[{ticker:"O:AAAA"}]});
    if(url.includes("snapshot/options"))return Response.json({results:{day:{close:2.8}}});
    return Response.json({results:[{t:1,o:92,h:93,l:89,c:90},{t:2,o:90,h:92,l:88,c:91}]});
  }
  return real(input,init);
};
