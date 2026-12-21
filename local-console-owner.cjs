'use strict';
const fs=require('node:fs');
const tty=require('node:tty');
const {StringDecoder}=require('node:string_decoder');
const {requestLocalTerminalSetup}=require('./local-terminal-setup.cjs');
const {formatLocalStatus}=require('./local-console-status.cjs');

// This process owns only its console. Its standard streams are private IPC
// with the local controller, not the MCP stream and not a shared file queue.
const inputFd=fs.openSync('\\\\.\\CONIN$','r+');
const outputFd=fs.openSync('\\\\.\\CONOUT$','r+');
const input=new tty.ReadStream(inputFd),output=new tty.WriteStream(outputFd);
const abort=new AbortController(),decoder=new StringDecoder('utf8'),ipcDecoder=new StringDecoder('utf8');
let state='initial',channel='',sessionId='',generation='',buffer='',ending=false,raw=false;
function send(value){
  if(ending)return false;
  return process.stdout.write(JSON.stringify({channel,sessionId,generation,...value})+'\n');
}
function stop(){
  if(ending)return;ending=true;abort.abort();
  if(raw){try{input.setRawMode(false);}catch{}raw=false;}
  input.pause();
  process.stdout.write('',()=>process.exit(0));
  setTimeout(()=>process.exit(1),1000).unref();
}
function localInput(data){
  if(state!=='attached'||ending)return;
  const text=typeof data==='string'?data:decoder.write(data);
  if(text&&!send({type:'input',text})){
    input.pause();process.stdout.once('drain',()=>{if(!ending&&state==='attached')input.resume();});
  }
}
function reportSize(){
  if(state!=='attached'||ending)return;
  const cols=output.columns||80,rows=output.rows||25;
  if(Number.isInteger(cols)&&cols>0&&cols<=500&&Number.isInteger(rows)&&rows>0&&rows<=300)send({type:'resize',cols,rows});
}
async function message(value){
  if(ending||!value||typeof value!=='object')return stop();
  if(state==='initial'){
    if(value.type!=='start'||!/^[a-f0-9]{64}$/.test(value.channel||'')||
       !/^shared-ps-[a-zA-Z0-9]{6}$/.test(value.sessionId||'')||
       !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.generation||'')||
       typeof value.deploymentDirectory!=='string')return stop();
    ({channel,sessionId,generation}=value);state='setup';
    try{
      const selection=await requestLocalTerminalSetup({sessionId,generation,deploymentDirectory:value.deploymentDirectory,agentProfiles:value.agentProfiles||[],profilesConfigured:value.profilesConfigured===true,signal:abort.signal,input,output,confirmationMode:'app_tool'});
      if(ending)return;
      if(selection.status!=='local_selection'){send({type:'cancelled'});return stop();}
      if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(selection.profileId||''))return stop();
      output.write(`\x1b]0;${selection.profileId} · ${sessionId}\x07`);
      state='selected';send({type:'selection',selection});
      output.write('\r\n本機設定已完成，正在驗證執行環境與等待遠端核准。\r\n');
    }catch(error){if(!ending){process.stderr.write(String(error.stack||error)+'\n');send({type:'failed'});stop();}}
    return;
  }
  if(value.channel!==channel||value.sessionId!==sessionId||value.generation!==generation)return stop();
  if(value.type==='cancel'||value.type==='close')return stop();
  if(value.type==='failure'&&['selected','attached'].includes(state)&&typeof value.text==='string'&&value.text.length<=512){
    state='failure';input.removeListener('data',localInput);
    try{if(!raw){input.setRawMode(true);raw=true;}input.once('data',stop);input.resume();
      output.write('\r\n'+value.text+'\r\n按任意鍵關閉此視窗（30 秒後自動關閉）。\r\n');
      setTimeout(stop,30000).unref();
    }catch{stop();}
    return;
  }
  if(value.type==='attach'&&state==='selected'){
    state='attached';input.setRawMode(true);raw=true;input.on('data',localInput);input.resume();send({type:'attached'});reportSize();output.on('resize',reportSize);return;
  }
  if(value.type==='output'&&['selected','attached'].includes(state)&&typeof value.text==='string'&&value.text.length<=65536){
    if(!output.write(value.text)){process.stdin.pause();output.once('drain',()=>{if(!ending)process.stdin.resume();});}
    return;
  }
  if(value.type==='status'&&['selected','attached'].includes(state)&&typeof value.text==='string'&&value.text.length<=512){output.write(formatLocalStatus(value.text,value.cursorLine));return;}
  stop();
}
process.stdin.on('data',chunk=>{
  buffer+=ipcDecoder.write(chunk);
  let index;
  while((index=buffer.indexOf('\n'))>=0){
    if(index>131072)return stop();
    const line=buffer.slice(0,index).replace(/\r$/,'');buffer=buffer.slice(index+1);
    let value;try{value=JSON.parse(line);}catch{return stop();}
    Promise.resolve(message(value)).catch(stop);
  }
  if(buffer.length>131072)stop();
});
process.stdin.on('end',stop);process.stdin.on('error',stop);process.stdout.on('error',stop);
send({type:'ready'});
