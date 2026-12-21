'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {stripVTControlCharacters}=require('node:util');
const {createTerminalTheme}=require('../terminal-theme.cjs');

test('terminal colors distinguish menu, prompts and summary without changing text',()=>{
  const theme=createTerminalTheme({stream:{isTTY:true},env:{}});
  const menu='\n╭─ Shared Terminal ───\n│  設定這次連線要使用的 Profile\n│  [1] MXCShell  ·  工作區文件操作\n│  遠端輸入尚未開放\n╰───';
  const colored=theme.message(menu,'menu');
  assert.equal(theme.enabled,true);
  assert.match(colored,/\x1b\[1;96m/);
  assert.match(colored,/\x1b\[1;92m/);
  assert.match(colored,/\x1b\[93m/);
  const lines=colored.split('\n').filter(Boolean);
  assert.match(lines[0],/^\x1b\[1;96m╭─ Shared Terminal/);
  assert.match(lines[1],/^\x1b\[1;96m│\x1b\[0m\x1b\[1;96m  設定這次連線要使用的 Profile/);
  assert.match(lines[2],/^\x1b\[1;96m│\x1b\[0m\x1b\[1;92m/);
  assert.match(lines[3],/^\x1b\[1;96m│\x1b\[0m\x1b\[93m/);
  assert.match(lines[4],/^\x1b\[1;96m╰/);
  assert.equal(stripVTControlCharacters(colored),menu);
  const summary='請確認本次設定：\n工作區: C:\\Example Path\n存取模式: rw';
  assert.equal(stripVTControlCharacters(theme.message(summary,'summary')),summary);
  assert.equal(stripVTControlCharacters(theme.paint('工作區絕對路徑：','prompt')),'工作區絕對路徑：');
});
test('non-interactive, NO_COLOR and dumb terminals receive plain text',()=>{
  for(const options of [
    {stream:{isTTY:false},env:{}},
    {stream:{isTTY:true},env:{NO_COLOR:'1'}},
    {stream:{isTTY:true},env:{TERM:'dumb'}}
  ]){
    const theme=createTerminalTheme(options);
    assert.equal(theme.enabled,false);
    assert.equal(theme.message('│  [1] MXCShell','menu'),'│  [1] MXCShell');
    assert.equal(theme.paint('選擇 Profile：','prompt'),'選擇 Profile：');
  }
});
