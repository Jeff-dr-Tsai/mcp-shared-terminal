'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {loadAgentProfiles}=require('../agent-tui-profile.cjs');
const {validateTemplateSelection,startTemplateProfile}=require('../profile-template.cjs');
const {runLocalProfileSetup}=require('../local-profile-setup.cjs');
const {createMxcshellSessionFlow}=require('../mxcshell-session-flow.cjs');
const {createProtectedMcp}=require('../protected-mcp.cjs');
const {startLegacyMxcshell}=require('../local-mxcshell-session.cjs');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'template-profile-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const workspace=path.join(dir,'workspace with spaces'),ref=path.join(dir,'reference with spaces'),ref2=path.join(dir,'reference,with,commas');fs.mkdirSync(workspace);fs.mkdirSync(ref);fs.mkdirSync(ref2);
  const executable=path.join(dir,'mxcshell.exe');fs.writeFileSync(executable,'test');
  const entry={id:7,name:'custom-mxcshell',type:'tui',command:executable,args:['open','--workspace','${location}','--access','${access}',{repeat:'references',args:['--readonly','${item}']}],
    required:{location:{prompt:'Workspace: '},access:{prompt:'Access: ro / rw: '}},
    optional:{references:{prompt:'Reference: '}}};
  const file=path.join(dir,'profiles.json');fs.writeFileSync(file,JSON.stringify({profiles:[entry]}));return {dir,workspace,ref,ref2,executable,entry,file,profiles:loadAgentProfiles(file)};}

test('plain text prompts render repeated arguments without shell splitting',async t=>{
  const f=fixture(t),prompts=[],answers=['7',f.workspace,'ro',f.ref,f.ref2,''];
  const selection=await runLocalProfileSetup({ask:async prompt=>{prompts.push(prompt);return answers.shift();},show:()=>{},sessionId:'shared-ps-Ab1234',generation:'00000000-0000-4000-8000-000000000001',deploymentDirectory:f.dir,agentProfiles:f.profiles,profilesConfigured:true,confirmationMode:'app_tool'});
  assert.equal(selection.profileId,'custom-mxcshell');assert.equal(selection.readiness,'process-started');assert.equal(selection.access,'unrestricted');
  assert.deepEqual(selection.args,['open','--workspace',fs.realpathSync(f.workspace),'--access','ro','--readonly',fs.realpathSync(f.ref),'--readonly',fs.realpathSync(f.ref2)]);
  assert.ok(prompts.includes('Access: ro / rw: '));
});

test('optional arguments, defaults and working directory remain distinct from the executable',t=>{
  const f=fixture(t);
  const item={id:2,name:'custom-agent',type:'tui',command:f.executable,args:['--root=${location}',{when:'label',args:['--label','${label}']},'${session...}'],cwd:'${location}',
    required:{location:{prompt:'Location:'}},optional:{label:{prompt:'Label:'},session:{prompt:'Resume:'}}};
  fs.writeFileSync(f.file,JSON.stringify({profiles:[item]}));const profile=loadAgentProfiles(f.file)[0];
  const inputs={location:f.workspace,label:'',session:'mxcshell.exe --conversation="hello world"'};
  const selected=validateTemplateSelection({profileId:profile.id,inputs},[profile]);
  assert.equal(selected.cwd,fs.realpathSync(f.workspace));assert.equal(selected.access,'unrestricted');
  assert.deepEqual(selected.args,[`--root=${fs.realpathSync(f.workspace)}`,'--conversation=hello world']);
  const calls=[],terminal={};startTemplateProfile(selected,profile,{spawnPty:(...args)=>{calls.push(args);return terminal;},env:{SHARED_TERMINAL_API_KEY:'secret'}});
  assert.equal(calls[0][0],fs.realpathSync(f.executable));assert.deepEqual(calls[0][1],selected.args);assert.equal(calls[0][2].env.SHARED_TERMINAL_API_KEY,undefined);
  assert.deepEqual(validateTemplateSelection({profileId:profile.id,inputs:{...inputs,session:'other --version'}},[profile]).args,[`--root=${fs.realpathSync(f.workspace)}`,'other','--version']);
});

test('a generic prompt accepts text as one argument without field type validation',t=>{
  const f=fixture(t),item={id:9,name:'plain-text',type:'tui',command:f.executable,args:['--message','${message}'],required:{message:{prompt:'Message:'}},optional:{}};
  fs.writeFileSync(f.file,JSON.stringify({profiles:[item]}));const profile=loadAgentProfiles(f.file)[0];
  const input='arbitrary text with spaces & symbols';const selected=validateTemplateSelection({profileId:profile.id,inputs:{message:input}},[profile]);
  assert.deepEqual(selected.inputs,{message:input});assert.deepEqual(selected.args,['--message',input]);
});

test('MXCShell template passes inputs through without Worker or program-specific validation',t=>{
  const f=fixture(t),profile=f.profiles[0];
  const selected=validateTemplateSelection({profileId:profile.id,inputs:{location:path.join(f.dir,'missing'),access:'not-a-mode',references:[]}},[profile]);
  assert.deepEqual(selected.args,['open','--workspace',path.join(f.dir,'missing'),'--access','not-a-mode']);
  const calls=[];startTemplateProfile(selected,profile,{spawnPty:(...args)=>{calls.push(args);return {};}});
  assert.deepEqual(calls[0][1],selected.args);assert.ok(!calls[0][1].includes('--verify-worker'));
});

test('legacy MXCShell launcher also starts without a Worker check or extra readiness arguments',t=>{
  const f=fixture(t),calls=[];
  const auth={workspace:f.workspace,access:'ro',readonly:[f.ref]};
  const launched=startLegacyMxcshell(auth,f.executable,{env:{SHARED_TERMINAL_API_KEY:'secret'},spawnPty:(...args)=>{calls.push(args);return {};}});
  assert.equal(launched.profileId,'mxcshell');
  assert.deepEqual(calls[0][1],['open','--workspace',f.workspace,'--access','ro','--readonly',f.ref]);
  assert.equal(calls[0][2].env.SHARED_TERMINAL_API_KEY,undefined);
});

test('rejects unresolved placeholders and invalid readiness definitions at load time',t=>{
  const f=fixture(t);
  for(const item of [{...f.entry,args:['${missing}']},{...f.entry,args:['--workspace=${references}',{repeat:'references',args:['${item}']}]},{...f.entry,readiness:{type:'unknown'}},{...f.entry,required:{location:{}}}]){
    fs.writeFileSync(f.file,JSON.stringify({profiles:[item]}));assert.throws(()=>loadAgentProfiles(f.file));
  }
});

test('a generic profile named mxcshell does not implicitly enable Worker validation',t=>{
  const f=fixture(t);const entry={...f.entry,name:'mxcshell'};
  fs.writeFileSync(f.file,JSON.stringify({profiles:[entry]}));const profile=loadAgentProfiles(f.file)[0];
  const selected=validateTemplateSelection({profileId:'mxcshell',inputs:{location:f.workspace,access:'ro',references:[]}},[profile]);
  assert.equal(selected.readiness,'process-started');assert.equal(selected.access,'unrestricted');
});

test('template activation binds inputs and expanded arguments and blocks early input',async t=>{
  const f=fixture(t),answers=['7',f.workspace,'ro',''];
  const terminal={writes:[],events:[],onData(){return {dispose(){}};},onExit(fn){this.events.push(fn);},write(v){this.writes.push(v);},kill(){for(const fn of this.events)fn({exitCode:1});}};
  let verified;
  const server=createProtectedMcp({sessionFactory:createMxcshellSessionFlow,deploymentDirectory:f.dir,agentProfiles:f.profiles,profilesConfigured:true,approvalMode:'host_tool',
    verifyLocalOrigin:async()=>true,verifyRuntime:async context=>{verified=context.authorization;return true;},
    requestAuthorization:ctx=>runLocalProfileSetup({...ctx,confirmationMode:'app_tool',show:()=>{},ask:async()=>answers.shift()}),
    startRuntime:selection=>({profileId:selection.profileId,ready:false,terminal})});
  const client=new Client({name:'template-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});return JSON.parse(r.content[0].text);};
  const pending=await call('open_terminal');assert.equal(pending.state,'AWAITING_APP_ACTIVATION');assert.equal(pending.runtime_verification,'process_started_only');
  assert.equal(verified.readiness,'process-started');assert.deepEqual(verified.args,pending.activation.args);
  assert.equal((await call('send_line',{text:'early'})).reason,'session_not_ready');
  assert.equal((await call('activate_terminal',{...pending.activation,inputs:{...pending.activation.inputs,access:'rw'}})).reason,'activation_context_mismatch');
  assert.equal((await call('activate_terminal',{...pending.activation,args:['open']})).reason,'activation_context_mismatch');
  assert.equal((await call('activate_terminal',pending.activation)).state,'READY');
  assert.equal((await call('send_line',{text:'ls'})).status,'accepted');assert.deepEqual(terminal.writes,['ls\r']);
  await call('close_terminal');
});
