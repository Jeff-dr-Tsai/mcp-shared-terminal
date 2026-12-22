'use strict';
const path=require('node:path');
const os=require('node:os');
const {randomBytes,randomUUID}=require('node:crypto');
const {stripVTControlCharacters,isDeepStrictEqual}=require('node:util');
const {createSessionController}=require('./session-controller.cjs');
const {requestRemoteApproval}=require('./remote-approval.cjs');
const {TerminalState}=require('./terminal-state.cjs');
const {TerminalReader}=require('./terminal-read.cjs');

// Local composition only. Callbacks come from the local process, never MCP
// arguments. Neither local-origin nor runtime verification has a permissive
// default. The existing host-shell bridge is not connected to this flow.
function createMxcshellSessionFlow({deploymentDirectory,server,requestAuthorization,
  verifyLocalOrigin=async()=>false,startRuntime=()=>{throw Error('Runtime unavailable.');},
  verifyRuntime=async()=>false,getRuntimeEvidence=()=>null,onApprovalRejected=()=>{},agentProfiles=[],approvalMode='elicitation',localTimeoutMs=300000,approvalTimeoutMs=60000,activationTimeoutMs=180000,cols=80,rows=25}={}) {
  if(typeof deploymentDirectory!=='string'||!path.isAbsolute(deploymentDirectory)||
     (requestAuthorization!==undefined&&typeof requestAuthorization!=='function')||
     typeof verifyLocalOrigin!=='function'||typeof startRuntime!=='function'||typeof verifyRuntime!=='function'||typeof getRuntimeEvidence!=='function'||typeof onApprovalRejected!=='function'||!['elicitation','host_tool'].includes(approvalMode)||
     !Number.isInteger(localTimeoutMs)||localTimeoutMs<1||localTimeoutMs>600000||
     !Number.isInteger(approvalTimeoutMs)||approvalTimeoutMs<1||approvalTimeoutMs>120000||!Number.isInteger(activationTimeoutMs)||activationTimeoutMs<1||activationTimeoutMs>300000||
     !Number.isInteger(cols)||cols<1||cols>500||!Number.isInteger(rows)||rows<1||rows>300)throw Error('Invalid local session configuration.');
  const sessionId=`shared-ps-${randomBytes(3).toString('hex')}`,generation=randomUUID();
  const abort=new AbortController();
  const reader=new TerminalReader();
  let terminalState=null,activeTerminal=null,latestSnapshot=null,legacy='',runtimeExited=false,pendingActivation=null,activationTimer=null;
  function clearActivation(){clearTimeout(activationTimer);activationTimer=null;pendingActivation=null;}
  function startCapturedRuntime(authorization){
    const launched=startRuntime(authorization),terminal=launched?.terminal;
    if(!terminal||typeof terminal.onData!=='function'||typeof terminal.onExit!=='function'){
      try{terminal?.kill();}catch{}
      throw Error('Runtime output is unavailable.');
    }
    const buildNumber=Number(os.release().split('.')[2]);
    let paused=false,subscription,state,lastCapture=0;
    try{
      state=new TerminalState({cols,rows,windowsPty:process.platform==='win32'&&Number.isInteger(buildNumber)?{backend:'conpty',buildNumber}:undefined,
        onUpdate:()=>{
          try{
            if(runtimeExited||terminalState!==state)return;
            if(Date.now()-lastCapture>=100||state.pending.length===0){latestSnapshot=state.snapshot();lastCapture=Date.now();}
            if(paused&&state.pendingLength<512*1024){paused=false;terminal.resume?.();}
          }catch{controller.revoke();}
        }});
      terminalState=state;activeTerminal=terminal;latestSnapshot=state.snapshot();runtimeExited=false;legacy='';
      subscription=terminal.onData(data=>{
        if(runtimeExited||terminalState!==state)return;
        try{
          legacy=(legacy+data).slice(-65536);state.write(data);
          if(!paused&&state.pendingLength>1024*1024&&typeof terminal.pause==='function'){paused=true;terminal.pause();}
        }catch{controller.revoke();}
      });
      terminal.onExit(()=>{
        runtimeExited=true;clearActivation();abort.abort();terminalState=null;activeTerminal=null;latestSnapshot=null;legacy='';subscription?.dispose?.();
        state.settled().then(()=>state.dispose()).catch(()=>{});
      });
      return launched;
    }catch(error){terminalState=null;activeTerminal=null;latestSnapshot=null;subscription?.dispose?.();state?.dispose();try{terminal.kill();}catch{}throw error;}
  }
  const controller=createSessionController({sessionId,generation,startRuntime:startCapturedRuntime,verifyRuntime,awaitingState:approvalMode==='host_tool'?'AWAITING_APP_ACTIVATION':'AWAITING_REMOTE_APPROVAL'});
  let opening,opened=false,reason=null,profileInfo=null;
  const status=()=>{const worker=getRuntimeEvidence();return {...controller.status(),...(profileInfo||{}),...(worker?{workspace:worker.workspace,worker}:{}),...(approvalMode==='host_tool'?{approval_basis:'client_policy_unverified',security_notice:'Shared Terminal 提供終端橋接；目標程式的權限與隔離由該程式管理，Shared Terminal 不驗證其是否生效。'}:{}),...(reason?{reason}:{} )};};
  function statusWithActivation(){
    if(!pendingActivation||controller.status().state!=='AWAITING_APP_ACTIVATION')return status();
    const a=pendingActivation.authorization;
    const worker=getRuntimeEvidence();
    return {...status(),...(worker?{workspace:worker.workspace,worker,runtime_verification:'worker_health_challenge'}:{runtime_verification:'process_started_only'}),activation:{sessionId:a.sessionId,generation:a.generation,workspace:worker?worker.workspace:a.workspace,readonly:[...a.readonly],...(worker?{worker}:{}),profileId:a.profileId,inputs:a.inputs,args:a.args,executable:a.executable,cwd:a.cwd,readiness:a.readiness}};
  }
  function revoke(){clearActivation();abort.abort();controller.revoke();return status();}
  function reject(value){reason=value;controller.revoke();return status();}
  async function interruptible(work){
    if(abort.signal.aborted)throw Error('cancelled');
    let onAbort;
    const stopped=new Promise((_,rejectPromise)=>{
      onAbort=()=>rejectPromise(Error('cancelled'));
      abort.signal.addEventListener('abort',onAbort,{once:true});
      if(abort.signal.aborted)onAbort();
    });
    try{return await Promise.race([Promise.resolve().then(work),stopped]);}
    finally{abort.signal.removeEventListener('abort',onAbort);}
  }
  async function run(){
    if(!requestAuthorization)return reject('local_terminal_not_attached');
    let timeout=false;
    const timer=setTimeout(()=>{timeout=true;abort.abort();},localTimeoutMs);
    try{
      const confirmation=await interruptible(()=>requestAuthorization({sessionId,generation,deploymentDirectory,agentProfiles,signal:abort.signal}));
      if(controller.status().state!=='AWAITING_AUTHORIZATION')return status();
      if(abort.signal.aborted)return reject(timeout?'local_authorization_timeout':'cancelled');
      if(confirmation?.status!=='local_selection')return reject('local_authorization_cancelled');
      // Input ownership is a separate condition; a TTY or a confirmation
      // object does not prove that the local user actually made the choice.
      const trusted=await interruptible(()=>verifyLocalOrigin({confirmation,signal:abort.signal}));
      if(controller.status().state!=='AWAITING_AUTHORIZATION')return status();
      if(abort.signal.aborted)return reject(timeout?'local_authorization_timeout':'cancelled');
      if(trusted!==true)return reject('local_confirmation_untrusted');
      let checked;
      checked=require('./profile-template.cjs').validateTemplateSelection(confirmation,agentProfiles);
      const accepted=controller.acceptLocalConfirmation({...confirmation,...checked});
      if(accepted.status==='rejected')return reject('invalid_local_confirmation');
      profileInfo={profileId:confirmation.profileId,workspace:checked.workspace};
    }catch{
      if(controller.status().state==='AWAITING_AUTHORIZATION')return reject(timeout?'local_authorization_timeout':abort.signal.aborted?'cancelled':'local_authorization_failed');
      return status();
    }finally{clearTimeout(timer);}
    const pending=await controller.startAndValidate();
    if(approvalMode==='host_tool'&&pending.state==='AWAITING_APP_ACTIVATION'){
      pendingActivation=pending;
      activationTimer=setTimeout(()=>{if(pendingActivation){reason='activation_timeout';revoke();}},activationTimeoutMs);activationTimer.unref();
      return statusWithActivation();
    }
    if(pending.state!=='AWAITING_REMOTE_APPROVAL')return status();
    const approval=await requestRemoteApproval(server,controller,pending,{signal:abort.signal,timeoutMs:approvalTimeoutMs,onRejected:onApprovalRejected});
    if(approval.status!=='accepted')reason=approval.reason;
    return status();
  }
  function open(){
    if(opening)return opened?Promise.resolve(statusWithActivation()):opening;
    if(controller.status().state!=='INITIALIZING')return Promise.resolve(status());
    controller.beginLocalAuthorization();
    opening=run().catch(()=>reject('session_failed')).finally(()=>{opened=true;});
    return opening;
  }
  function checkActivation(value){
    if(approvalMode!=='host_tool'||!pendingActivation||controller.status().state!=='AWAITING_APP_ACTIVATION')return {status:'rejected',reason:'session_not_awaiting_activation'};
    const a=pendingActivation.authorization;
    const worker=getRuntimeEvidence();
    if(!value||value.sessionId!==a.sessionId||value.generation!==a.generation||value.workspace!==(worker?worker.workspace:a.workspace)||!isDeepStrictEqual(value.worker,worker||undefined)||!Array.isArray(value.readonly)||JSON.stringify(value.readonly)!==JSON.stringify(a.readonly)||
      value.profileId!==a.profileId||value.executable!==a.executable||value.cwd!==a.cwd||value.readiness!==a.readiness||!isDeepStrictEqual(value.inputs,a.inputs)||!isDeepStrictEqual(value.args,a.args))return {status:'rejected',reason:'activation_context_mismatch'};
    return {status:'valid'};
  }
  function activate(value){
    const checked=checkActivation(value);
    if(checked.status!=='valid')return checked;
    const challenge=pendingActivation.challenge;clearActivation();
    const result=controller.resolveApproval({...challenge,action:'accept'});
    return result.state==='READY'?{...status(),status:'accepted'}:{...status(),status:'rejected',reason:'activation_failed'};
  }
  function readTerminal({characters=4000,view,cursor,max_chars=12000}={}){
    const state=terminalState;
    if(controller.status().state!=='READY'||runtimeExited||!state||!latestSnapshot)return {status:'rejected',reason:'session_not_ready'};
    if(!view&&cursor)return {status:'rejected',reason:'cursor_requires_view'};
    if(!view)return {status:'legacy',text:stripVTControlCharacters(legacy).slice(-characters)};
    return {...reader.read({session:sessionId,snapshot:latestSnapshot,view,cursor,maxChars:max_chars}),snapshot_status:state.busy||state.pending.length?'pending':'current'};
  }
  function resizeLocal(nextCols,nextRows){
    if(!terminalState||!activeTerminal||runtimeExited||!Number.isInteger(nextCols)||nextCols<1||nextCols>500||!Number.isInteger(nextRows)||nextRows<1||nextRows>300)return false;
    try{activeTerminal.resize(nextCols,nextRows);terminalState.resize(nextCols,nextRows);return true;}catch{controller.revoke();return false;}
  }
  async function localCursorLine(){
    const state=terminalState;if(!state||runtimeExited)return null;
    let timer;
    try{
      await Promise.race([state.settled(),new Promise(resolve=>{timer=setTimeout(resolve,150);})]);
      if(runtimeExited||terminalState!==state)return null;
      return state.cursorLine();
    }catch{return null;}finally{clearTimeout(timer);}
  }
  return Object.freeze({open,status,revoke,checkActivation,activate,sendLine:text=>controller.sendLine(text),
    readTerminal,resizeLocal,localCursorLine,
    readArtifact:()=>({status:'rejected',reason:'artifact_disabled'})});
}
module.exports={createMxcshellSessionFlow};
