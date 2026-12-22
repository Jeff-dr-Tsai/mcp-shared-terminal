'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {createProtectedMcp}=require('../protected-mcp.cjs');
const {createLocalMxcshellSession,workerScope}=require('../local-mxcshell-session.cjs');
const {normalizeTemplate,validateTemplateSelection}=require('../profile-template.cjs');

test('Worker flags and declared scope must match and use an absolute command',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'worker-scope-'));
  const runtime=path.join(dir,'runtime'),workspace=path.join(dir,'workspace');fs.mkdirSync(runtime);fs.mkdirSync(workspace);
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const executable=path.join(runtime,'mxcshell.exe');fs.writeFileSync(executable,'fixture');
  const declared_context={workspace,access:'ro',readonly:[]};
  const selection={executable,declared_context,args:['open','--verify-worker','--access','ro','--workspace',workspace]};
  assert.equal(workerScope(selection,{command:executable}).workspace,fs.realpathSync(workspace));
  assert.throws(()=>workerScope(selection,{command:'mxcshell.exe'}),/絕對/);
  assert.throws(()=>workerScope({...selection,args:['open','--verify-worker','--access','rw','--workspace',workspace]},{command:executable}),/不一致/);
  assert.throws(()=>workerScope({...selection,args:[...selection.args,'--verify-worker']},{command:executable}),/重複/);
});

for(const verified of [true,false,'cancel'])test(`MXCShell Worker ${verified} controls activation`,async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shared-worker-profile-'));
  const runtime=path.join(dir,'runtime'),workspace=path.join(dir,'workspace');fs.mkdirSync(runtime);fs.mkdirSync(workspace);
  const executable=path.join(runtime,'mxcshell.exe');fs.writeFileSync(executable,'fixture');fs.writeFileSync(path.join(runtime,'artifact-worker.exe'),'fixture');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const profile=normalizeTemplate({id:1,name:'mxcshell',type:'tui',command:executable,
    args:['open','--workspace','${location}','--access','${access}',{repeat:'references',args:['--readonly','${item}']},'--verify-worker'],
    required:{location:{prompt:'Location'},access:{prompt:'Access'}},optional:{references:{prompt:'References'}},
    declared_context:{workspace:'location',access:'access',readonly:'references'}});
  let spawned,gateVerified=false;const approvals=[];
  function spawnConsole(){
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
    let buffer='',base,closed=false;
    const send=value=>{if(!closed)child.stdout.write(JSON.stringify(value)+'\n');};
    const close=()=>{if(closed)return;closed=true;child.stdout.end();child.stderr.end();setImmediate(()=>child.emit('close',0));};child.kill=close;
    child.stdin.on('data',chunk=>{buffer+=chunk.toString('utf8');let pos;while((pos=buffer.indexOf('\n'))>=0){
      const message=JSON.parse(buffer.slice(0,pos));buffer=buffer.slice(pos+1);
      if(message.type==='start'){
        base={channel:message.channel,sessionId:message.sessionId,generation:message.generation};
        const selected=validateTemplateSelection({profileId:profile.id,inputs:{location:workspace,access:'ro',references:[]}},[profile]);
        send({...base,type:'selection',selection:{status:'local_selection',sessionId:message.sessionId,generation:message.generation,...selected}});
      }else if(message.type==='attach')send({...base,type:'attached'});else if(message.type==='close')close();
    }});child.stdin.on('end',close);setImmediate(()=>send({type:'ready'}));return child;
  }
  const terminal={pid:12345,writes:[],exit:[],onData(){return {dispose(){}};},onExit(fn){this.exit.push(fn);},write(value){this.writes.push(value);},kill(){for(const fn of this.exit)fn({exitCode:1});}};
  const createReadinessGate=async({sessionId,generation})=>({pipe:'\\\\.\\pipe\\mxcshell-ready-'+ 'a'.repeat(32),context:'b'.repeat(64),dispose(){},
    async verify(input){gateVerified=true;assert.equal(input.sessionId,sessionId);assert.equal(input.generation,generation);assert.equal(input.runtimeIdentity.pid,terminal.pid);assert.equal(input.authorization.workspace,fs.realpathSync(workspace));assert.equal(input.authorization.access,'ro');return verified!==false;}});
  const server=createProtectedMcp({sessionFactory:options=>createLocalMxcshellSession({...options,agentProfiles:[profile],profilesConfigured:true,spawnConsole,createReadinessGate,requestActivationApproval:()=>new Promise(resolve=>approvals.push(resolve)),spawnPty:(exe,args,options)=>{spawned={exe,args,options};return terminal;}}),multiSession:true});
  const client=new Client({name:'worker-profile-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const result=await client.callTool({name,arguments:args});return JSON.parse(result.content[0].text);};
  const opened=await call('open_terminal');assert.equal(gateVerified,true);assert.ok(spawned.args.includes('--verify-worker'));assert.ok(spawned.args.includes('--ready-pipe'));assert.ok(spawned.args.includes('--ready-context'));
  if(verified==='cancel'){
    const pending=call('activate_terminal',opened.activation);
    for(let i=0;i<50&&approvals.length<1;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(approvals.length,1);await call('close_terminal',{sessionId:opened.sessionId});
    approvals[0]({decision:'approve'});assert.equal((await pending).reason,'activation_cancelled');assert.deepEqual(terminal.writes,[]);
  }else if(verified){
    assert.equal(opened.state,'AWAITING_APP_ACTIVATION');assert.equal(opened.runtime_verification,'worker_health_challenge');
    assert.equal(opened.workspace,fs.realpathSync(workspace));assert.equal(opened.activation.cwd,fs.realpathSync(os.homedir()));
    assert.equal(opened.worker.access,'ro');assert.equal(opened.worker.isolation,'mxc-processcontainer');assert.deepEqual(opened.worker,opened.activation.worker);
    assert.equal((await call('send_line',{sessionId:opened.sessionId,text:'early'})).reason,'session_not_ready');
    assert.equal((await call('activate_terminal',{...opened.activation,worker:{...opened.worker,access:'rw'}})).reason,'activation_context_mismatch');assert.equal(approvals.length,0);
    const denied=call('activate_terminal',opened.activation);
    for(let i=0;i<50&&approvals.length<1;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(approvals.length,1);assert.equal((await call('send_line',{sessionId:opened.sessionId,text:'pending'})).reason,'session_not_ready');
    assert.equal((await call('activate_terminal',opened.activation)).reason,'local_approval_in_progress');
    approvals[0]({decision:'deny'});assert.equal((await denied).reason,'local_approval_denied');
    assert.equal((await call('send_line',{sessionId:opened.sessionId,text:'denied'})).reason,'session_not_ready');
    const timed=call('activate_terminal',opened.activation);
    for(let i=0;i<50&&approvals.length<2;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(approvals.length,2);approvals[1]({decision:'timeout'});assert.equal((await timed).reason,'local_approval_timeout');
    const accepted=call('activate_terminal',opened.activation);
    for(let i=0;i<50&&approvals.length<3;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(approvals.length,3);approvals[2]({decision:'approve'});
    const active=await accepted;assert.equal(active.state,'READY');assert.equal(active.local_approval,'windows_toast');
    assert.equal((await call('send_line',{sessionId:opened.sessionId,text:'ls'})).status,'accepted');
    await call('close_terminal',{sessionId:opened.sessionId});
  }else{assert.equal(opened.state,'FAILED');assert.notEqual(opened.runtime_verification,'worker_health_challenge');assert.equal((await call('send_line',{sessionId:opened.sessionId,text:'denied'})).status,'rejected');}
});
