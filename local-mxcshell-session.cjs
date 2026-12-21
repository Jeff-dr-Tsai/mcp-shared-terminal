'use strict';
const path=require('node:path');
const {createLocalConsoleSession}=require('./local-console-session.cjs');
const {createMxcshellSessionFlow}=require('./mxcshell-session-flow.cjs');
const {startAgentProfile,resolveExecutable}=require('./agent-tui-profile.cjs');
const {startTemplateProfile}=require('./profile-template.cjs');

// Compatibility for older sandbox-tui configurations. New profiles use the
// generic template launcher and pass their own program arguments.
function startLegacyMxcshell(authorization,executable,{spawnPty,env=process.env}={}){
  const args=['open','--workspace',authorization.workspace,'--access',authorization.access];
  for(const reference of authorization.readonly)args.push('--readonly',reference);
  const childEnv={...env};
  for(const name of Object.keys(childEnv))if(/^SHARED_TERMINAL_(?:.*(?:KEY|TOKEN|SECRET)|NEW_ID)$/i.test(name))delete childEnv[name];
  const launch=spawnPty??((...args)=>require('node-pty').spawn(...args));
  return {profileId:'mxcshell',ready:false,terminal:launch(executable,args,{cwd:path.dirname(executable),cols:80,rows:25,env:childEnv})};
}

// Composition for a locally trusted Windows account. The old remote host-shell
// bridge must be retired before this factory can be enabled for real clients.
function createLocalMxcshellSession({executablePath,server,ownerPath,hiddenForTest=false,agentProfiles=[],profilesConfigured=false,spawnConsole}={}){
  if(executablePath!==undefined&&(typeof executablePath!=='string'||!path.isAbsolute(executablePath)))throw Error('Invalid local MXCShell path.');
  const deploymentDirectory=executablePath?path.dirname(executablePath):__dirname;
  let flow,ended=false;
  const consoleSession=createLocalConsoleSession({ownerPath,hiddenForTest,spawnConsole,onLost:()=>session.revoke()});
  flow=createMxcshellSessionFlow({server,deploymentDirectory,agentProfiles,profilesConfigured,approvalMode:'host_tool',requestAuthorization:consoleSession.requestAuthorization,
    verifyLocalOrigin:async({confirmation,signal})=>{
      if(!consoleSession.verifyLocalOrigin({confirmation})||signal.aborted)return false;
      if(signal.aborted||!consoleSession.verifyLocalOrigin({confirmation}))return false;
      return true;
    },
    startRuntime:authorization=>{
      const selected=agentProfiles.find(item=>item.id===authorization.profileId);
      let runtime;
      if(authorization.profileKind==='template')runtime=startTemplateProfile(authorization,selected);
      else if(authorization.profileId==='mxcshell')runtime=startLegacyMxcshell(authorization,selected?resolveExecutable(selected.command):executablePath);
      else runtime=startAgentProfile(authorization,selected);
      try{consoleSession.bindRuntime(runtime.terminal,{onResize:flow.resizeLocal});}catch(error){try{runtime.terminal.kill();}catch{}throw error;}
      return runtime;
    },
    verifyRuntime:context=>!!agentProfiles.find(item=>item.id===context.authorization.profileId)||(!profilesConfigured&&context.authorization.profileId==='mxcshell'&&!!executablePath),
    onApprovalRejected:reason=>consoleSession.showFailure(reason==='unsupported'
      ? '遠端用戶端未宣告支援授權表單；尚未送出授權請求。遠端輸入仍關閉。'
      : '遠端授權未完成或已取消。遠端輸入仍關閉。')});
  function revoke(){ended=true;const result=flow.revoke();consoleSession.dispose();return result;}
  async function open(){
    const result=await flow.open();
    if(['AWAITING_APP_ACTIVATION','READY'].includes(result.state)&&!ended){
      const line=await flow.localCursorLine();
      if(ended||flow.status().state!==result.state)return flow.status();
      consoleSession.notify(result.state==='READY'?'遠端輸入已開放。':result.activation?.profileId?'CLI 已啟動；請回到 ChatGPT 確認啟用。遠端輸入尚未開放。':'工作區已就緒；請回到 ChatGPT 確認啟用。遠端輸入尚未開放。',line);
    }
    else{consoleSession.dispose();}
    return result;
  }
  async function activate(value,{signal}={}){
    if(signal?.aborted||ended)return {status:'rejected',reason:'activation_cancelled'};
    const line=await flow.localCursorLine();
    if(signal?.aborted||ended)return {status:'rejected',reason:'activation_cancelled'};
    const result=flow.activate(value);
    if(result.status==='accepted'&&!ended)consoleSession.notify('已收到啟用呼叫；遠端輸入已開放。ChatGPT 確認由 App 權限政策管理。',line);
    return result;
  }
  const session=Object.freeze({open,activate,status:flow.status,revoke,sendLine:flow.sendLine,readTerminal:flow.readTerminal,readArtifact:flow.readArtifact});
  return session;
}
module.exports={createLocalMxcshellSession,startLegacyMxcshell};
