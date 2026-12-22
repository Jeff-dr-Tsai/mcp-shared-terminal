'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const path=require('node:path');const {execFile}=require('node:child_process');const {promisify}=require('node:util');
test('real Worker verification gates the selected profile and returns its workspace',
  {skip:process.platform!=='win32'||!process.env.MXCSHELL_READY_EXE,timeout:45000},async()=>{
    const {stdout}=await promisify(execFile)(process.execPath,[path.join(__dirname,'fixtures','mxcshell-worker-profile-real.cjs')],{timeout:40000,env:process.env});
    assert.match(stdout,/Real Worker profile activation passed/);
  });
