'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {stripVTControlCharacters}=require('node:util');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {loadAgentProfiles}=require('../agent-tui-profile.cjs');
const {validateTemplateSelection,startTemplateProfile}=require('../profile-template.cjs');
const {runLocalProfileSetup}=require('../local-profile-setup.cjs');
const {createMxcshellSessionFlow}=require('../mxcshell-session-flow.cjs');
const {createProtectedMcp}=require('../protected-mcp.cjs');

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'generic-repeat-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const workspace=path.join(dir,'work area');fs.mkdirSync(workspace);
  const program=path.join(__dirname,'fixtures','generic-tui-arguments.cjs');
  const config={profiles:[{id:3,name:'generic-demo',type:'tui',command:process.execPath,cwd:'${location}',
    args:[program,{repeat:'sources',args:['--input=${item}']},{repeat:'labels',args:['--tag','${item}']}],
    required:{location:{prompt:'Location: '}},optional:{sources:{prompt:'Source: '},labels:{prompt:'Tag: '}}}]};
  const file=path.join(dir,'profiles.json');fs.writeFileSync(file,JSON.stringify(config));
  return {dir,workspace,program,profiles:loadAgentProfiles(file)};
}
async function select(f,sourceValues,labelValues){
  const answers=['3',f.workspace,...sourceValues,'',...labelValues,''];
  const result=await runLocalProfileSetup({sessionId:'shared-ps-Ab1234',generation:'00000000-0000-4000-8000-000000000001',deploymentDirectory:f.dir,
    profilesConfigured:true,agentProfiles:f.profiles,confirmationMode:'app_tool',show:()=>{},ask:async()=>{assert.ok(answers.length);return answers.shift();}});
  assert.equal(answers.length,0);return result;
}

test('repeat works with unrelated TUI flags, separate fields and no readiness adapter',async t=>{
  const f=fixture(t),selection=await select(f,['path with spaces','alpha,beta'],['first','-n']);
  assert.equal(selection.readiness,'process-started');assert.equal(selection.access,'unrestricted');
  assert.deepEqual(selection.inputs.sources,['path with spaces','alpha,beta']);assert.deepEqual(selection.inputs.labels,['first','-n']);
  assert.deepEqual(selection.args,[f.program,'--input=path with spaces','--input=alpha,beta','--tag','first','--tag','-n']);
  const none=validateTemplateSelection({profileId:'generic-demo',inputs:{location:f.workspace,sources:[],labels:[]}},f.profiles);
  assert.deepEqual(none.args,[f.program]);
  assert.throws(()=>validateTemplateSelection({profileId:'generic-demo',inputs:{location:f.workspace,sources:Array(9).fill('x'),labels:[]}},f.profiles),/重複輸入/);
});

test('a real ConPTY process receives generic repeated arguments exactly',
  {skip:process.platform!=='win32',timeout:20000},async t=>{
    const f=fixture(t),selection=await select(f,['path with spaces','alpha,beta'],['first','-n']);
    const terminal=startTemplateProfile(selection,f.profiles[0],{cols:400,rows:25}).terminal;
    let output='',exitCode;
    const exited=new Promise(resolve=>terminal.onExit(event=>{exitCode=event.exitCode;resolve();}));
    terminal.onData(text=>{output+=text;});
    await Promise.race([exited,new Promise((_,reject)=>setTimeout(()=>{try{terminal.kill();}catch{}reject(Error('TUI fixture did not exit.'));},10000).unref())]);
    assert.equal(exitCode,0);const clean=stripVTControlCharacters(output),marker='GENERIC_TUI_ARGUMENTS:';
    const line=clean.split(/\r?\n/).find(item=>item.includes(marker));assert.ok(line,clean);
    assert.deepEqual(JSON.parse(line.slice(line.indexOf(marker)+marker.length)),['--input=path with spaces','--input=alpha,beta','--tag','first','--tag','-n']);
  });

test('generic repeat values remain isolated behind the existing App activation gate',async t=>{
  const f=fixture(t),terminal={writes:[],events:[],onData(){return {dispose(){}};},onExit(fn){this.events.push(fn);},write(v){this.writes.push(v);},kill(){for(const fn of this.events)fn({exitCode:1});}};
  let started;
  const server=createProtectedMcp({sessionFactory:createMxcshellSessionFlow,deploymentDirectory:f.dir,agentProfiles:f.profiles,profilesConfigured:true,approvalMode:'host_tool',
    verifyLocalOrigin:async()=>true,verifyRuntime:async()=>true,requestAuthorization:async context=>{
      const selection=await select(f,['alpha,beta','two words'],['label']);return {...selection,sessionId:context.sessionId,generation:context.generation};
    },startRuntime:selection=>{started=selection;return {profileId:selection.profileId,ready:false,terminal};}});
  const client=new Client({name:'generic-repeat-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const result=await client.callTool({name,arguments:args});return JSON.parse(result.content[0].text);};
  const pending=await call('open_terminal');assert.equal(pending.state,'AWAITING_APP_ACTIVATION');
  assert.equal(pending.runtime_verification,'process_started_only');assert.equal(started.readiness,'process-started');
  assert.deepEqual(pending.activation.inputs.sources,['alpha,beta','two words']);
  assert.equal((await call('send_line',{text:'early'})).reason,'session_not_ready');
  assert.equal((await call('activate_terminal',{...pending.activation,inputs:{...pending.activation.inputs,sources:['changed']}})).reason,'activation_context_mismatch');
  assert.equal((await call('activate_terminal',pending.activation)).state,'READY');
  assert.equal((await call('send_line',{text:'hello'})).status,'accepted');assert.deepEqual(terminal.writes,['hello\r']);
  await call('close_terminal');
});
