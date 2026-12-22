'use strict';
const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {EventEmitter}=require('node:events');const {PassThrough}=require('node:stream');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {createProtectedMcp}=require('../../protected-mcp.cjs');const {createLocalMxcshellSession}=require('../../local-mxcshell-session.cjs');
const {normalizeTemplate,validateTemplateSelection}=require('../../profile-template.cjs');
async function main(){
  const base=fs.realpathSync(os.tmpdir()),workspace=fs.realpathSync(fs.mkdtempSync(path.join(base,'shared-real-worker-')));
  assert.equal(path.dirname(workspace).toLowerCase(),base.toLowerCase());
  const profile=normalizeTemplate({id:1,name:'mxcshell',type:'tui',command:process.env.MXCSHELL_READY_EXE,
    args:['open','--workspace','${location}','--access','${access}','--verify-worker'],required:{location:{prompt:'Location'},access:{prompt:'Access'}},optional:{},declared_context:{workspace:'location',access:'access'}});
  function spawnConsole(){
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();let buffer='',base,closed=false;
    const send=value=>{if(!closed)child.stdout.write(JSON.stringify(value)+'\n');};
    const close=()=>{if(closed)return;closed=true;child.stdout.end();child.stderr.end();setImmediate(()=>child.emit('close',0));};child.kill=close;
    child.stdin.on('data',chunk=>{buffer+=chunk.toString('utf8');let pos;while((pos=buffer.indexOf('\n'))>=0){
      const value=JSON.parse(buffer.slice(0,pos));buffer=buffer.slice(pos+1);
      if(value.type==='start'){
        base={channel:value.channel,sessionId:value.sessionId,generation:value.generation};
        const selection=validateTemplateSelection({profileId:profile.id,inputs:{location:workspace,access:'ro'}},[profile]);
        send({...base,type:'selection',selection:{status:'local_selection',sessionId:value.sessionId,generation:value.generation,...selection}});
      }else if(value.type==='attach')send({...base,type:'attached'});else if(value.type==='close')close();
    }});child.stdin.on('end',close);setImmediate(()=>send({type:'ready'}));return child;
  }
  const humanToast=process.argv.includes('--human-toast');
  const expected=process.argv.includes('--expect-deny')?'deny':'approve';
  const server=createProtectedMcp({sessionFactory:options=>createLocalMxcshellSession({...options,agentProfiles:[profile],profilesConfigured:true,spawnConsole,...(humanToast?{}:{requestActivationApproval:async()=>({decision:'approve'})})}),multiSession:true});
  const client=new Client({name:'real-worker-profile-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
  try{
    await Promise.all([server.connect(a),client.connect(b)]);
    const call=async(name,args={})=>{const result=await client.callTool({name,arguments:args});return JSON.parse(result.content[0].text);};
    const opened=await call('open_terminal');assert.equal(opened.state,'AWAITING_APP_ACTIVATION',JSON.stringify(opened));
    assert.equal(opened.runtime_verification,'worker_health_challenge');assert.equal(opened.worker.workspace,workspace);assert.equal(opened.worker.access,'ro');
    assert.equal((await call('send_line',{sessionId:opened.sessionId,text:'early'})).reason,'session_not_ready');
    if(humanToast)console.log(`Synthetic session: waiting for a real Windows toast (${expected}).`);
    const activation=await call('activate_terminal',opened.activation);
    if(expected==='deny'){
      assert.equal(activation.reason,'local_approval_denied',JSON.stringify(activation));
      assert.equal((await call('send_line',{sessionId:opened.sessionId,text:'after-denial'})).reason,'session_not_ready');
    }else{
      assert.equal(activation.state,'READY',JSON.stringify(activation));assert.equal(activation.local_approval,'windows_toast');
    }
    await call('close_terminal',{sessionId:opened.sessionId});
    console.log('Real Worker profile activation passed');
  }finally{await client.close();await server.close();const actual=fs.realpathSync(workspace);assert.equal(actual.toLowerCase(),workspace.toLowerCase());assert.equal(path.dirname(actual).toLowerCase(),base.toLowerCase());fs.rmSync(actual,{recursive:true,force:true});}
}
main().then(()=>process.exit(0),error=>{console.error(error.stack);process.exit(1);});
