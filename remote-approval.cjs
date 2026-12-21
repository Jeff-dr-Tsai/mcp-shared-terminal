'use strict';
const {createHash}=require('node:crypto');
const {ErrorCode}=require('@modelcontextprotocol/sdk/types.js');
const inFlight=new WeakSet();

// Trusted-controller adapter only. Never expose challenge or this function as
// a remotely callable approval tool; only an MCP elicitation reply is used.
async function requestRemoteApproval(server,controller,pending,{signal,timeoutMs=60000,onRejected=()=>{}}={}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('Invalid approval timeout.');
  const status=controller.status();
  if (status.state !== 'AWAITING_REMOTE_APPROVAL') return {status:'rejected',reason:'session_not_awaiting_approval'};
  if (inFlight.has(controller)) return {status:'rejected',reason:'approval_already_pending'};
  const a=pending?.authorization, c=pending?.challenge;
  const validText=value=>typeof value === 'string' && value.length > 0 && value.length <= 2048 && !/[\x00-\x1f\x7f-\x9f]/u.test(value);
  if (!a || !c || a.sessionId !== status.sessionId || a.generation !== status.generation ||
      c.sessionId !== status.sessionId || c.generation !== status.generation || a.profileId !== 'mxcshell' ||
      !validText(a.workspace) || !['ro','rw'].includes(a.access) || !Array.isArray(a.readonly) ||
      a.readonly.length > 8 || !a.readonly.every(validText) || !/^[a-f0-9]{64}$/.test(c.nonce || '') ||
      !/^[a-f0-9]{64}$/.test(c.authorizationHash || '')) {
    controller.revoke();
    return {status:'rejected',reason:'invalid_approval_context'};
  }
  const authorization={sessionId:a.sessionId,generation:a.generation,profileId:a.profileId,
    workspace:a.workspace,access:a.access,readonly:[...a.readonly]};
  const digest=createHash('sha256').update(JSON.stringify(authorization)).digest('hex');
  if (digest !== c.authorizationHash) {
    controller.revoke();
    return {status:'rejected',reason:'authorization_mismatch'};
  }
  const challenge={sessionId:c.sessionId,generation:c.generation,authorizationHash:c.authorizationHash,nonce:c.nonce};
  const settle=action=>{
    const session=controller.resolveApproval({...challenge,action});
    // A stale internal challenge must not leave an unattended runtime waiting
    // indefinitely after the approval request has ended.
    if (session.status === 'rejected' && controller.status().state === 'AWAITING_REMOTE_APPROVAL') {
      controller.revoke();
      return controller.status();
    }
    return session;
  };
  const reject=reason=>{try{onRejected(reason);}catch{}return {status:'rejected',reason,session:settle(reason)};};
  if (signal?.aborted) return reject('cancelled');
  try {
    if (!server.getClientCapabilities()?.elicitation?.form) return reject('unsupported');
  } catch { return reject('capabilities_unavailable'); }

  const abort=new AbortController();
  let timedOut=false;
  const externalAbort=()=>abort.abort();
  signal?.addEventListener('abort',externalAbort,{once:true});
  if (signal?.aborted) abort.abort();
  const timer=setTimeout(()=>{timedOut=true;abort.abort();},timeoutMs);
  let abortHandler;
  inFlight.add(controller);
  try {
    const cancelled=new Promise((_,rejectPromise)=>{
      abortHandler=()=>rejectPromise(new Error('Elicitation cancelled.'));
      if (abort.signal.aborted) abortHandler();
      else abort.signal.addEventListener('abort',abortHandler,{once:true});
    });
    const message=`Shared Terminal 工作區授權\nSession: ${authorization.sessionId}\nGeneration: ${authorization.generation}\nRuntime: MXCShell\n工作區: ${authorization.workspace}\n存取模式: ${authorization.access}\n唯讀參考: ${authorization.readonly.length ? authorization.readonly.join('；') : '無'}\n確認是否允許遠端操作這個已由本機授權的工作區？`;
    const request=abort.signal.aborted ? Promise.reject(new Error('Elicitation cancelled.')) : server.elicitInput({
      mode:'form',message,requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'允許遠端操作此工作區'}},required:['confirm']}
    },{timeout:timeoutMs,signal:abort.signal});
    const reply=await Promise.race([request,cancelled]);
    if (abort.signal.aborted || signal?.aborted) return reject(timedOut ? 'timeout' : 'cancelled');
    if (reply?.action !== 'accept' || reply.content?.confirm !== true) return reject(reply?.action === 'decline' ? 'declined' : (reply?.action === 'cancel' ? 'cancelled' : 'not_confirmed'));
    const session=settle('accept');
    return session.state === 'READY' && session.status !== 'rejected' ? {status:'accepted',session} : {status:'rejected',reason:'session_changed',session};
  } catch (error) {
    return reject(signal?.aborted ? 'cancelled' : ((timedOut || error?.code === ErrorCode.RequestTimeout) ? 'timeout' : 'elicitation_failed'));
  } finally {
    clearTimeout(timer);
    if (abortHandler) abort.signal.removeEventListener('abort',abortHandler);
    signal?.removeEventListener('abort',externalAbort);
    inFlight.delete(controller);
  }
}
module.exports={requestRemoteApproval};
