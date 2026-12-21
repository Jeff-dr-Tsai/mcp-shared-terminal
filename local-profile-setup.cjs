'use strict';
const {setupTemplateProfile}=require('./profile-template.cjs');

// Presentation for a locally owned terminal. This is not an MCP handler and
// does not establish that a particular keystroke came from a human.
async function runLocalProfileSetup({ask,show,sessionId,generation,signal,agentProfiles=[]}) {
  if(typeof ask!=='function'||typeof show!=='function')throw new Error('Invalid terminal setup adapter.');
  if(!Array.isArray(agentProfiles))throw new Error('Invalid local profiles.');
  const profiles=agentProfiles;
  if(!profiles.length)throw Error('沒有可用的 Profile，請設定 profiles.json。');
  const menu=profiles.map(profile=>`│  [${profile.number}] ${profile.id}`).join('\n');
  show(`\n╭─ Shared Terminal ──────────────────────────\n│  設定這次連線要使用的 Profile\n│\n${menu}\n│\n│  遠端輸入尚未開放；輸入 q 可取消。\n╰────────────────────────────────────────────`,'menu');
  try {
    let selected;
    for (;;) {
      if(signal?.aborted)return {status:'cancelled'};
      const answer=await ask('選擇 Profile：',signal);
      if(signal?.aborted)return {status:'cancelled'};
      if(typeof answer!=='string')throw new Error('Invalid terminal input.');
      const selection=answer.trim().toLowerCase();
      if(selection==='q'||selection==='cancel')return {status:'cancelled'};
      selected=profiles.find(profile=>selection===String(profile.number)||selection===profile.id);
      if(selected){
        try{return await setupTemplateProfile({ask,show,sessionId,generation,signal,profile:selected});}
        catch(error){if(signal?.aborted||error?.name==='AbortError')return {status:'cancelled'};show(`無法啟動或設定 ${selected.id}：${error.message}`,'warning');continue;}
      }
      show('請選擇清單中的 Profile；輸入 q 取消。','warning');
    }
  }catch(error){
    if(signal?.aborted||error?.name==='AbortError')return {status:'cancelled'};
    throw error;
  }
}
module.exports={runLocalProfileSetup};
