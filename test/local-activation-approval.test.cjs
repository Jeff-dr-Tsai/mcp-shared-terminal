'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');const {PassThrough}=require('node:stream');
const {requestLocalActivationApproval}=require('../local-activation-approval.cjs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function fakeSpawner(decide){
  return (_command,_args,options)=>{
    assert.equal(options.windowsHide,true);
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
    let input='',closed=false;
    child.kill=()=>{if(closed)return;closed=true;child.stdout.end();child.stderr.end();setImmediate(()=>child.emit('close',1));};
    child.stdin.on('data',chunk=>{
      input+=chunk;
      const index=input.indexOf('\n');if(index<0)return;
      const line=input.slice(0,index);input=input.slice(index+1);
      if(line==='cancel'){child.kill();return;}
      const request=JSON.parse(line);decide(request,result=>{
        if(closed)return;closed=true;child.stdout.end(JSON.stringify(result));child.stderr.end();setImmediate(()=>child.emit('close',0));
      });
    });
    return child;
  };
}
test('local helper accepts only the correlated response',async()=>{
  for(const decision of ['approve','deny','timeout','dismissed']){
    const result=await requestLocalActivationApproval({profileId:'mxcshell',timeoutMs:1000,spawnProcess:fakeSpawner((request,respond)=>respond({requestId:request.requestId,decision}))});
    assert.equal(result.decision,decision);
  }
  const wrong=await requestLocalActivationApproval({profileId:'mxcshell',timeoutMs:1000,spawnProcess:fakeSpawner((_request,respond)=>respond({requestId:'wrong',decision:'approve'}))});
  assert.equal(wrong.decision,'failed');
});
test('only one prompt is visible at a time and a cancelled queued request never starts',async()=>{
  let firstRespond,firstRequest,secondStarted=false;
  const first=requestLocalActivationApproval({profileId:'mxcshell',timeoutMs:1000,spawnProcess:fakeSpawner((request,respond)=>{firstRequest=request;firstRespond=respond;})});
  for(let i=0;i<50&&!firstRespond;i++)await delay(10);
  assert.ok(firstRespond);
  const abort=new AbortController();
  const second=requestLocalActivationApproval({profileId:'mxcshell',signal:abort.signal,timeoutMs:1000,spawnProcess:fakeSpawner(()=>{secondStarted=true;})});
  await delay(20);assert.equal(secondStarted,false);abort.abort();assert.equal((await second).decision,'cancelled');
  firstRespond({requestId:firstRequest.requestId,decision:'deny'});assert.equal((await first).decision,'deny');
});
test('cancelling a shown prompt cannot return a late approval',async()=>{
  const abort=new AbortController();let respond,request;
  const pending=requestLocalActivationApproval({profileId:'mxcshell',signal:abort.signal,timeoutMs:1000,spawnProcess:fakeSpawner((value,callback)=>{request=value;respond=callback;})});
  for(let i=0;i<50&&!respond;i++)await delay(10);
  assert.ok(respond);abort.abort();assert.equal((await pending).decision,'cancelled');
  respond({requestId:request.requestId,decision:'approve'});
});
