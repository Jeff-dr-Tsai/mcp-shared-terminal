'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');

// Called only by trusted local controller code, after local configuration.
// Same-account local programs are trusted by the selected deployment model.
async function createLocalReadinessGate({sessionId,generation,spawnProcess=spawn,timeoutMs=15000}={}){
  if(!/^shared-ps-[a-zA-Z0-9]{6}$/.test(sessionId||'')||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(generation||'')||
     typeof spawnProcess!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw Error('Invalid readiness configuration.');
  const name='mxcshell-ready-'+randomBytes(16).toString('hex');
  const pipe=`\\\\.\\pipe\\${name}`,context=randomBytes(32).toString('hex');
  const allow=new Set(['SYSTEMROOT','WINDIR','USERPROFILE','HOMEDRIVE','HOMEPATH','LOCALAPPDATA','APPDATA','TEMP','TMP','PATH','PATHEXT','COMSPEC']);
  const env={};for(const [key,value] of Object.entries(process.env))if(allow.has(key.toUpperCase()))env[key]=value;
  const child=spawnProcess('pwsh.exe',
    ['-NoLogo','-NoProfile','-NonInteractive','-File',path.join(__dirname,'local-ready-pipe.ps1'),'-Name',name],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env});
  let readyResolve,readyReject,doneResolve,doneReject,seenReady=false,seenMessage=false,message,buffer='',bytes=0,closed=false,used=false;
  const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
  const done=new Promise((resolve,reject)=>{doneResolve=resolve;doneReject=reject;});
  // Rejections can occur before the caller is ready to await the result.
  done.catch(()=>{});
  const decoder=new StringDecoder('utf8');
  const startupTimer=setTimeout(()=>fail(Error('Readiness pipe startup timed out.')),timeoutMs);
  function stop(){if(closed)return;closed=true;clearTimeout(startupTimer);try{child.stdin.end();}catch{}try{child.kill();}catch{}}
  function fail(error){if(closed)return;readyReject(error);doneReject(error);stop();}
  child.stdout.on('data',chunk=>{
    if(closed)return;
    bytes+=chunk.length;if(bytes>131072){fail(Error('Readiness response exceeds limit.'));return;}
    buffer+=decoder.write(chunk);let index;
    while(!closed&&(index=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,index).replace(/\r$/,'');buffer=buffer.slice(index+1);
      let value;try{value=JSON.parse(line);}catch{fail(Error('Invalid readiness response.'));return;}
      if(value?.type==='ready'&&!seenReady&&!seenMessage){seenReady=true;clearTimeout(startupTimer);readyResolve();}
      else if(value?.type==='message'&&seenReady&&!seenMessage){seenMessage=true;message=value;}
      else{fail(Error('Unexpected readiness response.'));return;}
    }
  });
  child.stderr.resume();
  child.stdin.on('error',()=>fail(Error('Readiness pipe control failed.')));
  child.on('error',()=>fail(Error('Readiness pipe process failed.')));
  child.on('close',code=>{
    if(closed)return;
    closed=true;clearTimeout(startupTimer);
    if(code===0&&seenReady&&seenMessage&&!buffer.trim())doneResolve(message);
    else{const error=Error('Readiness pipe closed without a complete result.');readyReject(error);doneReject(error);}
  });
  await ready;
  async function verify({sessionId:actualSession,generation:actualGeneration,authorization,runtimeIdentity,signal}={}){
    if(used)return false;used=true;
    if(actualSession!==sessionId||actualGeneration!==generation||signal?.aborted){stop();return false;}
    let timer,onAbort;
    const cancelled=new Promise((_,reject)=>{
      onAbort=()=>reject(Error('Readiness verification cancelled.'));
      signal?.addEventListener('abort',onAbort,{once:true});
      timer=setTimeout(()=>reject(Error('Readiness verification timed out.')),timeoutMs);
      if(signal?.aborted)onAbort();
    });
    try{
      const result=await Promise.race([done,cancelled]);
      if(signal?.aborted||result?.local!==true||!Number.isInteger(result.clientPid)||
         !Number.isInteger(runtimeIdentity?.pid)||result.clientPid!==runtimeIdentity.pid||typeof result.payload!=='string')return false;
      const data=JSON.parse(result.payload);
      const samePath=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
      return data?.version===1&&data.event==='worker_ready'&&data.context===context&&data.process_id===result.clientPid&&
        authorization?.sessionId===sessionId&&authorization?.generation===generation&&(authorization.profileId==='mxcshell'||authorization.readiness==='mxcshell-worker')&&
        samePath(data.workspace,authorization.workspace)&&data.access===authorization.access&&Array.isArray(data.readonly)&&
        Array.isArray(authorization.readonly)&&data.readonly.length===authorization.readonly.length&&
        data.readonly.every((item,index)=>samePath(item,authorization.readonly[index]));
    }catch{return false;}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);stop();}
  }
  return Object.freeze({pipe,context,verify,dispose:stop});
}
module.exports={createLocalReadinessGate};
