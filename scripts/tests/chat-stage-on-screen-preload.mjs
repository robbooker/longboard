// Loaded into the Next dev server for chat-stage-on-screen-browser.mjs (one preload per test):
//  - the Gainers Table tests' fake Polygon (chat-gainers-table-preload.mjs): no real market data;
//  - the server's Ably REST publishes (any *.ably.* host) go to the test's local hub on
//    127.0.0.1:54739 instead, over plain HTTP (as chat-polls-preload.mjs). No real Ably is reached.
import './chat-gainers-table-preload.mjs';
import http from 'node:http';
import https from 'node:https';
const HUB={host:'127.0.0.1',port:54739};
const original=https.request;
https.request=function(...args){
 let url=null,options={},callback;
 for(const a of args){if(typeof a==='string'||a instanceof URL)url=new URL(String(a));else if(typeof a==='function')callback=a;else if(a&&typeof a==='object')options=a;}
 const host=url?.hostname||options.hostname||String(options.host||'').split(':')[0];
 if(!/(^|\.)ably(-realtime)?\.(io|net|com)$/.test(host))return original.apply(this,args);
 const {agent:_a,createConnection:_c,servername:_s,...rest}=options;
 const redirected={...rest,protocol:'http:',hostname:HUB.host,host:HUB.host,port:HUB.port,path:url?url.pathname+url.search:options.path};
 return callback?http.request(redirected,callback):http.request(redirected);
};
