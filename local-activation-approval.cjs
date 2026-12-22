'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');

// Serialize prompts because the visible text does not distinguish sessions.
let active=false;
const waiting=[];
function pump(){
  if(active)return;
  while(waiting.length){
    const entry=waiting.shift();
    if(entry.signal?.aborted){entry.finish(null);continue;}
    active=true;let released=false;
    entry.finish(()=>{if(released)return;released=true;active=false;pump();});
    return;
  }
}
function acquire(signal){
  return new Promise(resolve=>{
    let done=false;
    const entry={signal,finish(value){if(done)return;done=true;signal?.removeEventListener('abort',cancel);resolve(value);}};
    const cancel=()=>{const index=waiting.indexOf(entry);if(index>=0)waiting.splice(index,1);entry.finish(null);};
    if(signal?.aborted){entry.finish(null);return;}
    signal?.addEventListener('abort',cancel,{once:true});waiting.push(entry);pump();
  });
}
async function requestLocalActivationApproval({profileId,signal,timeoutMs=45000,spawnProcess=spawn}={}){
  if(typeof profileId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(profileId)||!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>60000||typeof spawnProcess!=='function')return {decision:'failed'};
  const release=await acquire(signal);
  if(!release)return {decision:'cancelled'};
  try{
    if(signal?.aborted)return {decision:'cancelled'};
    const requestId=randomBytes(16).toString('hex');
    const allowed=new Set(['SYSTEMROOT','WINDIR','USERPROFILE','HOMEDRIVE','HOMEPATH','LOCALAPPDATA','APPDATA','TEMP','TMP','PATH','PATHEXT','COMSPEC']);
    const env={};for(const [key,value] of Object.entries(process.env))if(allowed.has(key.toUpperCase()))env[key]=value;
    return await new Promise(resolve=>{
      let child,output='',finished=false,timer,cancelTimer,cancelRequested=false;
      const finish=decision=>{
        if(finished)return;finished=true;clearTimeout(timer);clearTimeout(cancelTimer);signal?.removeEventListener('abort',cancel);
        if(child&&['cancelled','failed','timeout'].includes(decision))try{child.kill();}catch{}
        resolve({decision});
      };
      const cancel=()=>{
        if(finished||cancelRequested)return;cancelRequested=true;
        try{child.stdin.end('cancel\n');}catch{try{child?.kill();}catch{}finish('cancelled');return;}
        cancelTimer=setTimeout(()=>{try{child.kill();}catch{}finish('cancelled');},2000);
      };
      try{
        const preferred='C:\\Program Files\\PowerShell\\7\\pwsh.exe';
        child=spawnProcess(fs.existsSync(preferred)?preferred:'pwsh.exe',['-NoLogo','-NoProfile','-NonInteractive','-MTA','-File',path.join(__dirname,'local-activation-toast.ps1')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env});
        timer=setTimeout(()=>{try{child.kill();}catch{}finish('timeout');},timeoutMs+5000);
        signal?.addEventListener('abort',cancel,{once:true});
        child.stdout.setEncoding('utf8');child.stdout.on('data',data=>{output+=data;if(output.length>8192){try{child.kill();}catch{}finish('failed');}});
        child.stderr.resume();child.on('error',()=>finish('failed'));child.stdin.on('error',()=>finish('failed'));
        child.on('close',code=>{
          if(cancelRequested)return finish('cancelled');
          if(code!==0)return finish('failed');
          try{const result=JSON.parse(output.trim());if(result.requestId!==requestId||!['approve','deny','dismissed','timeout','failed','cancelled'].includes(result.decision))return finish('failed');finish(result.decision);}
          catch{finish('failed');}
        });
        if(signal?.aborted)return cancel();
        child.stdin.write(JSON.stringify({requestId,profile:profileId,timeoutMs})+'\n');
      }catch{try{child?.kill();}catch{}finish('failed');}
    });
  }finally{release();}
}
module.exports={requestLocalActivationApproval};
