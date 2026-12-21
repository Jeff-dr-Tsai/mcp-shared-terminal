'use strict';
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const {spawnLocalConsole}=require('./local-console-launch.cjs');

// One console owner and one private inherited IPC channel per session.
// The chosen model trusts programs running as this same local Windows user.
function createLocalConsoleSession({ownerPath=path.join(__dirname,'local-console-owner.cjs'),spawnConsole=spawnLocalConsole,hiddenForTest=false,onLost=()=>{}}={}){
  if(typeof spawnConsole!=='function'||typeof onLost!=='function')throw Error('Invalid local console configuration.');
  let child,state='initial',context,channel,selectionText,terminal,resizeLocal,selectionResolve,selectionReject,closed=false,expectedClose=false,killTimer,buffer='';
  const decoder=new StringDecoder('utf8');
  function envelope(value){return {channel,sessionId:context.sessionId,generation:context.generation,...value};}
  function send(value){
    if(closed||!child||child.stdin.destroyed)throw Error('Local console channel is closed.');
    const ok=child.stdin.write(JSON.stringify(envelope(value))+'\n');
    if(child.stdin.writableLength>1024*1024)throw Error('Local console output is blocked.');
    return ok;
  }
  function shutdown(unexpected=false){
    if(closed)return;closed=true;clearTimeout(killTimer);
    context?.signal?.removeEventListener('abort',dispose);
    try{child?.stdin.end();}catch{}
    if(unexpected){selectionReject?.(Error('Local console disconnected.'));try{onLost();}catch{}}
  }
  function fail(){
    if(closed)return;
    selectionReject?.(Error('Local console channel failed.'));
    try{child?.kill();}catch{}
    shutdown(true);
  }
  function dispose(){
    if(closed||state==='failure')return;expectedClose=true;
    if(state==='starting'||state==='setup')selectionResolve?.({status:'cancelled'});
    try{if(state!=='initial')send({type:'close'});}catch{}
    try{child?.stdin.end();}catch{}
    killTimer=setTimeout(()=>{try{child?.kill();}catch{}},1000);killTimer.unref();
  }
  function onMessage(value){
    if(closed||expectedClose)return;
    if(!value||typeof value!=='object')return fail();
    if(state==='starting'){
      if(value.type!=='ready')return fail();
      state='setup';
      try{send({type:'start',deploymentDirectory:context.deploymentDirectory,agentProfiles:context.agentProfiles||[],profilesConfigured:context.profilesConfigured===true});}catch{fail();}
      return;
    }
    if(value.channel!==channel||value.sessionId!==context.sessionId||value.generation!==context.generation)return fail();
    if(value.type==='selection'&&state==='setup'){
      const selection=value.selection;
      if(!selection||selection.status!=='local_selection'||selection.sessionId!==context.sessionId||selection.generation!==context.generation)return fail();
      selectionText=JSON.stringify(selection);state='selected';selectionResolve(selection);return;
    }
    if(value.type==='cancelled'&&state==='setup'){state='cancelled';selectionResolve({status:'cancelled'});return;}
    if(value.type==='failed'&&state==='setup')return fail();
    if(value.type==='attached'&&state==='attaching'){state='attached';return;}
    if(value.type==='input'&&state==='attached'&&typeof value.text==='string'&&value.text.length<=65536){
      try{terminal.write(value.text);}catch{fail();}return;
    }
    if(value.type==='resize'&&state==='attached'&&Number.isInteger(value.cols)&&value.cols>0&&value.cols<=500&&Number.isInteger(value.rows)&&value.rows>0&&value.rows<=300){
      try{if(resizeLocal(value.cols,value.rows)!==true)fail();}catch{fail();}return;
    }
    fail();
  }
  function requestAuthorization(value){
    if(state!=='initial')return Promise.reject(Error('Local console already started.'));
    if(!value||!/^shared-ps-[a-zA-Z0-9]{6}$/.test(value.sessionId||'')||
       !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.generation||'')||
       typeof value.deploymentDirectory!=='string'||!path.isAbsolute(value.deploymentDirectory))return Promise.reject(Error('Invalid local setup context.'));
    if(value.signal?.aborted)return Promise.resolve({status:'cancelled'});
    context=value;channel=randomBytes(32).toString('hex');state='starting';
    try{child=spawnConsole({ownerPath,hiddenForTest,sessionId:value.sessionId});}catch(error){state='failed';return Promise.reject(error);}
    const pending=new Promise((resolve,reject)=>{selectionResolve=resolve;selectionReject=reject;});
    child.stdout.on('data',chunk=>{
      buffer+=decoder.write(chunk);let index;
      while((index=buffer.indexOf('\n'))>=0){
        if(index>131072)return fail();
        const line=buffer.slice(0,index).replace(/\r$/,'');buffer=buffer.slice(index+1);
        let value;try{value=JSON.parse(line);}catch{return fail();}
        onMessage(value);
      }
      if(buffer.length>131072)fail();
    });
    child.stderr.resume();child.stdin.on('error',fail);child.on('error',fail);
    child.on('close',()=>shutdown(!expectedClose&&state!=='cancelled'));
    value.signal?.addEventListener('abort',dispose,{once:true});
    if(value.signal?.aborted)dispose();
    return pending;
  }
  function verifyLocalOrigin({confirmation}={}){
    return !closed&&state==='selected'&&typeof selectionText==='string'&&JSON.stringify(confirmation)===selectionText;
  }
  function bindRuntime(value,{onResize=()=>true}={}){
    if(closed||state!=='selected'||!value||typeof value.onData!=='function'||typeof value.onExit!=='function'||typeof value.write!=='function')throw Error('Cannot attach the local terminal.');
    if(typeof onResize!=='function')throw Error('Invalid local resize callback.');
    terminal=value;resizeLocal=onResize;state='attaching';
    terminal.onData(data=>{
      if(closed||expectedClose)return;
      try{
        for(let from=0;from<data.length;){
          let end=Math.min(from+16384,data.length);
          if(end<data.length&&/[\uD800-\uDBFF]/u.test(data[end-1])&&/[\uDC00-\uDFFF]/u.test(data[end]))end--;
          send({type:'output',text:data.slice(from,end)});from=end;
        }
      }catch{fail();}
    });
    terminal.onExit(()=>{if(state!=='failure')dispose();});
    try{send({type:'attach'});}catch(error){fail();throw error;}
  }
  function notify(text,cursorLine=null){
    if(!closed&&['selected','attaching','attached'].includes(state)&&typeof text==='string'&&text.length<=512){
      try{send({type:'status',text,cursorLine});}catch{fail();}
    }
  }
  function showFailure(text){
    if(closed||expectedClose||!['selected','attaching','attached'].includes(state)||typeof text!=='string'||text.length>512)return;
    try{send({type:'failure',text});state='failure';expectedClose=true;
      killTimer=setTimeout(()=>{try{child?.stdin.end();child?.kill();}catch{}},30000);killTimer.unref();
    }catch{fail();}
  }
  return Object.freeze({requestAuthorization,verifyLocalOrigin,bindRuntime,notify,showFailure,dispose});
}
module.exports={createLocalConsoleSession};
