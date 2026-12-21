'use strict';
const net=require('node:net');
const path=require('node:path');
const {spawn}=require('node:child_process');
const [pipeName,ownerPath]=process.argv.slice(2);
if(!/^shared-terminal-tab-[a-f0-9]{32}$/.test(pipeName||'')||!path.isAbsolute(ownerPath||''))throw Error('Invalid terminal tab arguments.');
const pipe=net.createConnection(`\\\\.\\pipe\\${pipeName}`);
let owner,ending=false;
function stop(code=0){if(ending)return;ending=true;try{owner?.stdin.end();}catch{}try{owner?.kill();}catch{}try{pipe.destroy();}catch{}process.exitCode=code;}
pipe.on('connect',()=>{
  try{owner=spawn(process.execPath,[ownerPath],{stdio:['pipe','pipe','pipe'],windowsHide:false});}
  catch{stop(1);return;}
  pipe.pipe(owner.stdin);owner.stdout.pipe(pipe,{end:false});
  owner.stderr.pipe(process.stderr,{end:false});
  owner.on('error',()=>stop(1));
  owner.on('close',code=>{if(!ending){ending=true;pipe.end();process.exitCode=code===0?0:1;}});
  owner.stdin.on('error',()=>stop(1));
});
pipe.on('end',()=>stop());pipe.on('error',()=>stop(1));pipe.on('close',()=>stop());
