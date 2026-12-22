'use strict';
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {createLocalConsoleSession}=require('./local-console-session.cjs');
const {createMxcshellSessionFlow}=require('./mxcshell-session-flow.cjs');
const {startTemplateProfile,validateTemplateSelection}=require('./profile-template.cjs');
const {validateSelection}=require('./worker-scope.cjs');
const {createMxcshellProfile}=require('./runtime-profile.cjs');
const {createLocalReadinessGate}=require('./local-readiness-gate.cjs');

function workerScope(selection,profile){
  if(!path.isAbsolute(profile.command)||!selection.declared_context)throw Error('Worker 驗證需要絕對程式路徑及 declared_context。');
  const declared=selection.declared_context,args=selection.args,found={readonly:[]};
  if(args[0]!=='open')throw Error('Worker 驗證必須使用 open。');
  for(let i=1;i<args.length;i++){
    const flag=args[i];
    if(flag==='--verify-worker'&&!found.verify){found.verify=true;continue;}
    if(flag==='--readonly'&&i+1<args.length){found.readonly.push(args[++i]);continue;}
    if((flag==='--workspace'||flag==='--access')&&!Object.hasOwn(found,flag)&&i+1<args.length){found[flag]=args[++i];continue;}
    throw Error('Worker 驗證包含重複或不支援的參數。');
  }
  if(!found.verify||found['--workspace']!==declared.workspace||found['--access']!==declared.access||!isDeepStrictEqual(found.readonly,declared.readonly))throw Error('Worker 驗證的啟動參數與工作區設定不一致。');
  return validateSelection(declared,path.dirname(selection.executable));
}

// Composition for a locally trusted Windows account. The old remote host-shell
// bridge must be retired before this factory can be enabled for real clients.
function createLocalMxcshellSession({server,ownerPath,hiddenForTest=false,agentProfiles=[],spawnConsole,spawnPty,createReadinessGate=createLocalReadinessGate}={}){
  const deploymentDirectory=__dirname;
  let flow,ended=false,readyGate=null,scope=null,evidence=null;
  const consoleSession=createLocalConsoleSession({ownerPath,hiddenForTest,spawnConsole,onLost:()=>session.revoke()});
  flow=createMxcshellSessionFlow({server,deploymentDirectory,agentProfiles,approvalMode:'host_tool',requestAuthorization:consoleSession.requestAuthorization,
    verifyLocalOrigin:async({confirmation,signal})=>{
      if(!consoleSession.verifyLocalOrigin({confirmation})||signal.aborted)return false;
      const selected=agentProfiles.find(item=>item.id===confirmation.profileId);
      if(selected?.id==='mxcshell'&&selected.type==='tui'){
        const checked=validateTemplateSelection(confirmation,agentProfiles);
        if(checked.args.includes('--verify-worker')){
          scope=workerScope(checked,selected);
          const gate=await createReadinessGate({sessionId:confirmation.sessionId,generation:confirmation.generation});
          if(signal.aborted){gate.dispose();return false;}
          readyGate=gate;
        }
      }
      if(signal.aborted||!consoleSession.verifyLocalOrigin({confirmation})){readyGate?.dispose();return false;}
      return true;
    },
    startRuntime:authorization=>{
      const selected=agentProfiles.find(item=>item.id===authorization.profileId);
      const runtime=readyGate?createMxcshellProfile({executablePath:authorization.executable,spawnPty}).start(scope,{readyChannel:readyGate,cwd:authorization.cwd}):startTemplateProfile(authorization,selected);
      try{consoleSession.bindRuntime(runtime.terminal,{onResize:flow.resizeLocal});}catch(error){try{runtime.terminal.kill();}catch{}throw error;}
      return runtime;
    },
    verifyRuntime:async context=>{
      if(!readyGate)return !!agentProfiles.find(item=>item.id===context.authorization.profileId);
      const verified=await readyGate.verify({...context,authorization:{...scope,sessionId:context.sessionId,generation:context.generation,profileId:'mxcshell'}});
      if(verified)evidence=Object.freeze({...scope,readonly:Object.freeze([...scope.readonly]),isolation:'mxc-processcontainer',verification:'worker_health_challenge'});
      return verified;
    },
    getRuntimeEvidence:()=>evidence,
    onApprovalRejected:reason=>consoleSession.showFailure(reason==='unsupported'
      ? '遠端用戶端未宣告支援授權表單；尚未送出授權請求。遠端輸入仍關閉。'
      : '遠端授權未完成或已取消。遠端輸入仍關閉。')});
  function revoke(){ended=true;readyGate?.dispose();const result=flow.revoke();consoleSession.dispose();return result;}
  async function open(){
    const result=await flow.open();
    if(['AWAITING_APP_ACTIVATION','READY'].includes(result.state)&&!ended){
      const line=await flow.localCursorLine();
      if(ended||flow.status().state!==result.state)return flow.status();
      consoleSession.notify('工作區已就緒；等待用戶端啟用。遠端輸入尚未開放。',line);
    }
    else{readyGate?.dispose();consoleSession.dispose();}
    return result;
  }
  async function activate(value,{signal}={}){
    if(signal?.aborted||ended)return {status:'rejected',reason:'activation_cancelled'};
    const line=await flow.localCursorLine();
    if(signal?.aborted||ended)return {status:'rejected',reason:'activation_cancelled'};
    const result=flow.activate(value);
    if(result.status==='accepted'&&!ended)consoleSession.notify('已收到啟用呼叫；遠端輸入已開放。',line);
    return result;
  }
  const session=Object.freeze({open,activate,status:flow.status,revoke,sendLine:flow.sendLine,readTerminal:flow.readTerminal,readArtifact:flow.readArtifact});
  return session;
}
module.exports={createLocalMxcshellSession,workerScope};
