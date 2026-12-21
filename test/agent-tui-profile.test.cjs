'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {loadAgentProfiles,splitArguments}=require('../agent-tui-profile.cjs');
const {normalizeTemplate,validateTemplateSelection,startTemplateProfile}=require('../profile-template.cjs');

test('profile loader accepts generic templates and rejects duplicate or legacy profiles',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'profile-loader-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'profiles.json');
  const item={id:2,name:'agent',type:'tui',command:process.execPath,args:[],required:{},optional:{}};
  fs.writeFileSync(file,JSON.stringify({profiles:[item]}));assert.equal(loadAgentProfiles(file)[0].id,'agent');
  for(const profiles of [[item,item],[{...item,type:'powershell'}],[{...item,type:'ai-agent-tui'}],[{...item,type:'sandbox-tui'}]]){
    fs.writeFileSync(file,JSON.stringify({profiles}));assert.throws(()=>loadAgentProfiles(file));
  }
});

test('argument parsing supports quoted values without invoking a shell',()=>{
  assert.deepEqual(splitArguments('--name "two words" --flag'),['--name','two words','--flag']);
  assert.throws(()=>splitArguments('"unterminated'));
});

test('generic profile communicates with a real Windows PTY process', {skip:process.platform!=='win32',timeout:20000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-profile-'));
  const script=path.join(__dirname,'fixtures','agent-tui-test.cjs');
  const profile=normalizeTemplate({id:2,name:'agent',type:'tui',command:process.execPath,args:[script],required:{},optional:{}});
  const selection=validateTemplateSelection({profileId:'agent',inputs:{}},[profile]);
  const terminal=startTemplateProfile(selection,profile).terminal;
  const exited=new Promise(resolve=>terminal.onExit(resolve));
  t.after(async()=>{try{terminal.write('EXIT\r');}catch{}await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,3000))]);fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  let output='',resolveReady,resolveEcho;
  const ready=new Promise(resolve=>{resolveReady=resolve;}),echo=new Promise(resolve=>{resolveEcho=resolve;});
  terminal.onData(text=>{output+=text;if(output.includes('FAKE_AGENT_STARTED'))resolveReady();if(output.includes('RECEIVED:hello'))resolveEcho();});
  await ready;terminal.write('hello\r');await echo;
});
