'use strict';
// Connection-wide diagnostics only. This is not proof of caller identity and
// must never be used to grant access or to invent a client capability.
function createCapabilityObserver(){
  let initializeCount=0,discoverCount=0;const recent=[];
  function observe(message){
    if(!message||typeof message!=='object')return;
    if(message.method==='server/discover'){discoverCount++;return;}
    if(message.method!=='initialize')return;
    initializeCount++;
    const p=message.params||{},caps=p.capabilities;
    const version=['2024-11-05','2025-03-26','2025-06-18','2025-11-25','2026-07-28'].includes(p.protocolVersion)?p.protocolVersion:'other';
    recent.push({protocol_version:version,capabilities_present:!!caps,elicitation_declared:!!caps?.elicitation,form_declared:!!caps?.elicitation?.form});
    if(recent.length>8)recent.shift();
  }
  function snapshot(){return {scope:'shared_stdio_process_not_caller_identity',initialize_count:initializeCount,discover_count:discoverCount,recent_initializations:recent.map(x=>({...x}))};}
  return Object.freeze({observe,snapshot});
}
function observeTransport(transport,observer){
  const originalStart=transport.start.bind(transport);
  transport.start=()=>{
    const onmessage=transport.onmessage;
    transport.onmessage=(message,...rest)=>{try{observer.observe(message);}catch{}return onmessage?.(message,...rest);};
    return originalStart();
  };
  return transport;
}
module.exports={createCapabilityObserver,observeTransport};
