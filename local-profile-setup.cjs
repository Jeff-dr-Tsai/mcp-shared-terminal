'use strict';
const {runLocalAuthorization}=require('./local-authorization.cjs');
const path=require('node:path');
const {setupAgentProfile,setupPowerShellProfile,resolveExecutable}=require('./agent-tui-profile.cjs');
const {setupTemplateProfile}=require('./profile-template.cjs');
// Locally registered setup adapters; a future profile can provide its own
// configuration flow without making shared-terminal depend on MXCShell.
const LOCAL_PROFILES=Object.freeze([
  Object.freeze({id:'mxcshell',title:'MXCShell',description:'工作區文件操作',setup:runLocalAuthorization}),
]);

// Presentation for a locally owned terminal. This is not an MCP handler and
// does not establish that a particular keystroke came from a human.
async function runLocalProfileSetup({ask,show,sessionId,generation,deploymentDirectory,signal,confirmationMode='local',agentProfiles=[],profilesConfigured=false}) {
  if(typeof ask!=='function'||typeof show!=='function')throw new Error('Invalid terminal setup adapter.');
  if(!Array.isArray(agentProfiles))throw new Error('Invalid local profiles.');
  const configured=agentProfiles.map(profile=>({id:profile.id,number:profile.number,title:profile.id,
    description:profile.type==='powershell'?'PowerShell':profile.type==='sandbox-tui'?'工作區文件操作':'AI Agent TUI',
    setup:context=>profile.type==='tui'?setupTemplateProfile({...context,profile}):profile.type==='powershell'?setupPowerShellProfile({...context,profile}):profile.type==='sandbox-tui'
      ?runLocalAuthorization({...context,deploymentDirectory:path.dirname(resolveExecutable(profile.command))})
      :setupAgentProfile({...context,profile})}));
  const profiles=profilesConfigured?configured:[...LOCAL_PROFILES,...configured];
  const menu=profiles.map((profile,index)=>`│  [${profile.number??index+1}] ${profile.title}  ·  ${profile.description}`).join('\n');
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
      selected=profiles.find((profile,index)=>selection===String(profile.number??index+1)||selection===profile.id);
      if(selected){
        try{return await selected.setup({ask,show,sessionId,generation,deploymentDirectory,signal,confirmationMode});}
        catch(error){if(signal?.aborted||error?.name==='AbortError')return {status:'cancelled'};show(`無法啟動或設定 ${selected.title}：${error.message}`,'warning');continue;}
      }
      show('請選擇清單中的 Profile；輸入 q 取消。','warning');
    }
  }catch(error){
    if(signal?.aborted||error?.name==='AbortError')return {status:'cancelled'};
    throw error;
  }
}
module.exports={runLocalProfileSetup};
