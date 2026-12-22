'use strict';
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const { createProtectedSession } = require('./protected-session.cjs');

// The default factory stays fail-closed. The local entry point explicitly
// chooses the MXCShell session; no MCP argument may choose a factory.
function createProtectedMcp({sessionFactory=createProtectedSession,openTimeoutMs=100000,capabilityObserver,multiSession=false,...options}={}) {
  if(!Number.isInteger(openTimeoutMs)||openTimeoutMs<1||openTimeoutMs>100000)throw Error('Invalid open timeout.');
  const instructions='Call open_terminal and wait for local profile setup and program startup. When it returns AWAITING_APP_ACTIVATION, call activate_terminal with its exact activation fields. A local Windows notification must be approved before input is enabled. Use sessionId for subsequent calls. The selected program may have the current user\'s full privileges; the server does not independently verify sandbox restrictions. Client approval policies still apply.';
  const server = new McpServer({name:'shared-terminal',version:'0.1.0'}, {instructions});
  // This factory is selected by trusted local code, never by an MCP request.
  const singleSession = multiSession?null:sessionFactory({...options,server:server.server});
  const sessions=new Map();
  function reap(){for(const [id,item] of sessions){const status=item.status();if(status.state==='TERMINATED'||(status.state==='FAILED'&&!['runtime_stop_failed','runtime_stop_timeout'].includes(status.failure)))sessions.delete(id);}}
  function resolveSession(sessionId){
    if(!multiSession)return {session:singleSession};
    if(sessionId){const session=sessions.get(sessionId);return session?{session}:{error:'session_not_found'};}
    reap();
    if(sessions.size===1)return {session:sessions.values().next().value};
    return {error:sessions.size?'session_id_required':'session_not_found'};
  }
  const reply = value => ({...(value.status === 'rejected' || value.state === 'FAILED' || (value.state === 'TERMINATED' && value.reason) ? {isError:true} : {}),content:[{type:'text',text:JSON.stringify(value)}]});
  server.registerTool('open_terminal',{description:'Open local profile setup and start the selected program. Once setup and program startup complete, return activation details; remote input remains disabled until activate_terminal is called. The program may have full current-user privileges; sandbox scope is not independently verified. Client approval policies still apply.',inputSchema:{},annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}},async(_args,extra)=>{
    let session=singleSession;
    if(multiSession){
      reap();if(sessions.size>=8)return reply({status:'rejected',reason:'session_limit_reached'});
      session=sessionFactory({...options,server:server.server});
      const id=session.status()?.sessionId;
      if(typeof id!=='string'||sessions.has(id))return reply({status:'rejected',reason:'session_creation_failed'});
      sessions.set(id,session);
    }
    let timer,onAbort;
    const cancelled=new Promise(resolve=>{
      const finish=reason=>{session.revoke();resolve({status:'rejected',reason});};
      timer=setTimeout(()=>finish('open_timeout'),openTimeoutMs);
      onAbort=()=>finish('open_cancelled');
      if(extra?.signal?.aborted)onAbort();else extra?.signal?.addEventListener('abort',onAbort,{once:true});
    });
    try{
      const result=await Promise.race([session.open(),cancelled]);
      if(result.reason==='unsupported'){
        let initial;try{initial=server.server.getClientCapabilities();}catch{}
        const perRequest=extra?._meta?.['io.modelcontextprotocol/clientCapabilities'];
        return reply({...result,approval_diagnostic:{
          initialization_capabilities_present:!!initial,
          initialization_elicitation_declared:!!initial?.elicitation,
          initialization_form_declared:!!initial?.elicitation?.form,
          request_capabilities_present:!!perRequest,
          request_form_declared:!!perRequest?.elicitation?.form,
          request_openai_form_declared:!!perRequest?.extensions?.['openai/elicitation']?.form,
          elicitation_request_attempted:false
        }});
      }
      return reply(result);
    }
    finally{clearTimeout(timer);extra?.signal?.removeEventListener('abort',onAbort);}
  });
  server.registerTool('activate_terminal',{description:'Request a local Windows notification approval for the exact session and startup details returned by open_terminal. Input remains blocked unless the person approves. The selected program may have full current-user privileges; sandbox restrictions are not independently verified. Client approval policies still apply.',annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true},inputSchema:{
    sessionId:z.string().regex(/^shared-ps-[a-zA-Z0-9]{6}$/),generation:z.string().uuid(),workspace:z.string().min(1).max(2048).describe('Worker workspace when a Worker health check was completed; otherwise the process starting directory. Not independent proof of ongoing sandbox enforcement.'),readonly:z.array(z.string().min(1).max(2048)).max(8),profileId:z.string().min(1).max(64).optional(),session:z.string().max(8192).optional(),
    inputs:z.record(z.string().min(1).max(64),z.union([z.string().max(8192),z.array(z.string().max(8192)).max(8)])).optional(),args:z.array(z.string().max(8192)).max(256).optional(),executable:z.string().min(1).max(2048).optional(),cwd:z.string().min(1).max(2048).optional(),readiness:z.literal('process-started').optional(),
    worker:z.object({workspace:z.string().min(1).max(2048),access:z.enum(['ro','rw']),readonly:z.array(z.string().min(1).max(2048)).max(8),isolation:z.literal('mxc-processcontainer'),verification:z.literal('worker_health_challenge')}).strict().optional().describe('Controller-reported scope for a one-time Worker health check. This does not independently attest later operating-system enforcement or restrict the host Controller.')
  }},async (args,extra)=>{const found=resolveSession(args.sessionId);return reply(found.error?{status:'rejected',reason:found.error}:typeof found.session.activate==='function'?await found.session.activate(args,{signal:extra?.signal}):{status:'rejected',reason:'activation_unavailable'});});
  server.registerTool('list_terminals',{description:'List active Shared Terminal sessions and their current states.',inputSchema:{},annotations:{readOnlyHint:true}},()=>{if(!multiSession)return reply({sessions:[singleSession.status()]});reap();return reply({sessions:[...sessions.values()].map(item=>item.status())});});
  const sessionIdSchema=z.string().regex(/^shared-ps-[a-zA-Z0-9]{6}$/).optional();
  server.registerTool('terminal_status',{description:'Read a session state. Supply sessionId when more than one exists.',inputSchema:{sessionId:sessionIdSchema},annotations:{readOnlyHint:true}},({sessionId})=>{const found=resolveSession(sessionId);return reply(found.error?{status:'rejected',reason:found.error}:found.session.status());});
  server.registerTool('diagnose_approval',{description:'Read sanitized MCP capability diagnostics for this shared stdio process. Does not start a terminal or grant access.',inputSchema:{},annotations:{readOnlyHint:true}},(_args,extra)=>{
    let initial;try{initial=server.server.getClientCapabilities();}catch{}
    const perRequest=extra?._meta?.['io.modelcontextprotocol/clientCapabilities'];
    return reply({status:'diagnostic',initialization_elicitation_declared:!!initial?.elicitation,
      initialization_form_declared:!!initial?.elicitation?.form,request_capabilities_present:!!perRequest,
      request_elicitation_declared:!!perRequest?.elicitation,request_form_declared:!!perRequest?.elicitation?.form,
      request_openai_form_declared:!!perRequest?.extensions?.['openai/elicitation']?.form,
      transport:capabilityObserver?.snapshot?.()||{available:false}});
  });
  server.registerTool('send_line',{description:'Send input to the selected program in a ready session. It may execute actions with the current user\'s privileges. Client approval policies still apply. Supply sessionId when more than one exists.',inputSchema:{sessionId:sessionIdSchema,text:z.string().min(1).max(8192)},annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}},({sessionId,text})=>{const found=resolveSession(sessionId);return reply(found.error?{status:'rejected',reason:found.error}:found.session.sendLine(text));});
  server.registerTool('read_terminal',{description:'Read output only when the protected session is ready. screen is the visible viewport; history is bounded raw PTY output.',
    inputSchema:{sessionId:sessionIdSchema,characters:z.number().int().min(1).max(65536).default(4000),view:z.enum(['screen','history']).optional(),
      cursor:z.string().min(1).max(2048).optional(),max_chars:z.number().int().min(1).max(65536).default(12000)},annotations:{readOnlyHint:true}},async args=>{
        const found=resolveSession(args.sessionId);if(found.error)return reply({status:'rejected',reason:found.error});
        const value=await found.session.readTerminal(args);
        return value.status==='legacy'?{content:[{type:'text',text:value.text}]}:reply(value);
      });
  server.registerTool('read_artifact',{description:'Artifact access is disabled for these sessions.',inputSchema:{}},()=>reply({status:'rejected',reason:'artifact_disabled'}));
  server.registerTool('close_terminal',{description:'Cancel or revoke one terminal session. Supply sessionId when more than one exists.',inputSchema:{sessionId:sessionIdSchema}},({sessionId})=>{const found=resolveSession(sessionId);return reply(found.error?{status:'rejected',reason:found.error}:found.session.revoke());});
  server.server.onclose=()=>{if(singleSession)singleSession.revoke();for(const item of sessions.values())item.revoke();sessions.clear();};
  return server;
}
module.exports={createProtectedMcp};
