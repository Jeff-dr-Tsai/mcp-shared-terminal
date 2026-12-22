'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');

const fieldName=/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
function directory(value){
  if(typeof value!=='string'||!path.isAbsolute(value))throw Error('請輸入已存在的絕對目錄路徑。');
  const resolved=fs.realpathSync(value);if(!fs.statSync(resolved).isDirectory())throw Error('必須輸入資料夾。');return resolved;
}
function normalizeTemplate(item){
  if(typeof item.command!=='string'||!item.command.trim()||/[\x00-\x1f\x7f]/.test(item.command)||!Array.isArray(item.args)||item.args.length>128||!plain(item.required)||!plain(item.optional))throw Error('tui Profile 需要 command、args 與 required/optional 物件。');
  const fields={};
  for(const [required,group] of [[true,item.required],[false,item.optional]])for(const [name,definition] of Object.entries(group)){
    if(!fieldName.test(name)||['__proto__','constructor','prototype','item'].includes(name)||Object.hasOwn(fields,name)||!plain(definition)||
       typeof definition.prompt!=='string'||!definition.prompt.trim()||definition.prompt.length>512)throw Error(`無效的 Profile 欄位：${name}`);
    fields[name]={prompt:definition.prompt,required,repeat:false};
  }
  if(Object.keys(fields).length>32)throw Error('Profile 欄位過多。');
  for(const arg of item.args)if(plain(arg)&&typeof arg.repeat==='string'){
    if(!Object.hasOwn(fields,arg.repeat))throw Error(`重複參數引用未定義欄位：${arg.repeat}`);
    fields[arg.repeat].repeat=true;
  }
  const validateToken=(token,repeatField)=>{
    if(typeof token!=='string'||token.length>8192||/[\x00-\x1f\x7f]/.test(token))throw Error('啟動參數無效。');
    const matches=[...token.matchAll(/\$\{([^}]+)\}/g)];
    for(const match of matches){
      const spread=match[1].endsWith('...'),name=spread?match[1].slice(0,-3):match[1];
      if(name==='item'&&repeatField&&!spread)continue;
      if(!Object.hasOwn(fields,name))throw Error(`啟動參數引用未定義欄位：${name}`);
      if(spread&&token!==match[0])throw Error(`欄位 ${name} 不能在文字內展開成多個參數。`);
      if(!spread&&fields[name].repeat)throw Error(`重複欄位 ${name} 必須展開或逐項使用。`);
    }
    if(/\$\{/.test(token.replace(/\$\{[^}]+\}/g,'')))throw Error('啟動參數中的變數格式不正確。');
  };
  for(const arg of item.args){
    if(typeof arg==='string')validateToken(arg);
    else if(plain(arg)&&typeof arg.when==='string'&&Object.hasOwn(fields,arg.when)&&Array.isArray(arg.args)&&arg.args.length>0&&arg.args.length<=16)arg.args.forEach(token=>validateToken(token));
    else if(plain(arg)&&typeof arg.repeat==='string'&&Object.hasOwn(fields,arg.repeat)&&Array.isArray(arg.args)&&arg.args.length>0&&arg.args.length<=16)arg.args.forEach(token=>validateToken(token,arg.repeat));
    else throw Error('啟動參數格式不正確。');
  }
  if(item.cwd!==undefined){validateToken(item.cwd);if(/\$\{[^}]+\.\.\.\}/.test(item.cwd))throw Error('cwd 不能展開多值欄位。');}
  if(item.readiness!==undefined)throw Error('Profile 不再支援 readiness；請移除此設定。');
  let declaredContext;
  if(item.declared_context!==undefined){
    const c=item.declared_context;
    if(!plain(c)||Object.keys(c).some(key=>!['workspace','access','readonly'].includes(key))||typeof c.workspace!=='string'||typeof c.access!=='string'||
      !fields[c.workspace]?.required||fields[c.workspace].repeat||!fields[c.access]?.required||fields[c.access].repeat||
      (c.readonly!==undefined&&(typeof c.readonly!=='string'||!Object.hasOwn(fields,c.readonly)||!fields[c.readonly].repeat)))throw Error('declared_context 必須對應已定義的輸入欄位。');
    declaredContext={workspace:c.workspace,access:c.access,...(c.readonly!==undefined?{readonly:c.readonly}:{})};
  }
  return {id:item.name,number:item.id,type:'tui',command:item.command.trim(),args:item.args,fields,cwd:item.cwd,...(declaredContext?{declaredContext}:{})};
}
function validateValue(profile,name,value){
  const field=profile.fields[name];
  if(field.repeat){
    if(!Array.isArray(value)||value.length>8||value.some(v=>typeof v!=='string'||v.length>8192||/[\x00-\x1f\x7f]/.test(v)))throw Error(`${name} 的重複輸入不正確。`);
    return [...value];
  }
  if(typeof value!=='string'||value.length>8192||/[\x00-\x1f\x7f]/.test(value))throw Error(`${name} 的內容不正確。`);
  return value;
}
function validateInputs(profile,input){
  if(!plain(input)||Object.keys(input).some(name=>!Object.hasOwn(profile.fields,name)))throw Error('Profile 輸入欄位不正確。');
  const values={};
  for(const [name,field] of Object.entries(profile.fields)){
    const value=input[name];
    if(value===undefined||value===''||(Array.isArray(value)&&!value.length)){
      if(field.required)throw Error(`必須輸入 ${name}。`);
      values[name]=field.repeat?[]:'';continue;
    }
    values[name]=validateValue(profile,name,value);
  }
  return values;
}
function renderArgs(profile,inputs){
  const {splitArguments}=require('./agent-tui-profile.cjs');
  const render=(token,item)=>{
    const spread=/^\$\{([a-zA-Z_][a-zA-Z0-9_]*)\.\.\.\}$/.exec(token);
    if(spread){
      const value=inputs[spread[1]];if(Array.isArray(value))return value;
      if(!value)return [];
      const parts=splitArguments(value),name=value=>path.win32.basename(value).toLowerCase().replace(/\.exe$/,'');
      if(parts.length&&name(parts[0])===name(profile.command))parts.shift();
      return parts;
    }
    const names=[...token.matchAll(/\$\{([^}]+)\}/g)].map(m=>m[1]);
    if(names.some(name=>name!=='item'&&inputs[name]===''&&!profile.fields[name].required))return [];
    return [token.replace(/\$\{([^}]+)\}/g,(_,name)=>name==='item'?item:inputs[name])];
  };
  const out=[];
  for(const arg of profile.args){
    if(typeof arg==='string')out.push(...render(arg));
    else if(arg.when){const value=inputs[arg.when];if(value!==''&&(!Array.isArray(value)||value.length))for(const token of arg.args)out.push(...render(token));}
    else for(const item of inputs[arg.repeat])for(const token of arg.args)out.push(...render(token,item));
  }
  if(out.length>256||out.some(v=>typeof v!=='string'||v.length>8192))throw Error('展開後的啟動參數過多或過長。');
  return out;
}
function validateTemplateSelection(value,profiles){
  const profile=profiles.find(item=>item.id===value?.profileId&&item.type==='tui');
  if(!profile)throw Error('找不到所選的 TUI Profile。');
  const inputs=validateInputs(profile,value.inputs),args=renderArgs(profile,inputs);
  if(Buffer.byteLength(JSON.stringify({inputs,args}),'utf8')>65536)throw Error('Profile 輸入與參數過長。');
  const {resolveExecutable}=require('./agent-tui-profile.cjs');
  const executable=resolveExecutable(profile.command);
  const cwd=profile.cwd?directory(profile.cwd.replace(/\$\{([^}]+)\}/g,(_,name)=>inputs[name])):directory(os.homedir());
  const readiness='process-started',workspace=cwd,access='unrestricted',readonly=[];
  const mapping=profile.declaredContext;
  const declared_context=mapping?{source:'profile_inputs',verification:'not_verified',workspace:inputs[mapping.workspace],access:inputs[mapping.access],readonly:mapping.readonly?[...inputs[mapping.readonly]]:[]}:undefined;
  return {profileKind:'template',profileId:profile.id,workspace,access,readonly,inputs,args,executable,cwd,readiness,...(declared_context?{declared_context}:{})};
}
async function setupTemplateProfile({ask,show,sessionId,generation,signal,profile}){
  const values={};
  const question=async prompt=>{if(signal?.aborted)throw Object.assign(Error('Cancelled'),{name:'AbortError'});const answer=await ask(prompt,signal);if(signal?.aborted)throw Object.assign(Error('Cancelled'),{name:'AbortError'});return answer.trim();};
  show(`Shared Terminal 本機設定 — 遠端輸入尚未開放\nRuntime: ${profile.id}\n輸入 cancel 可取消。`,'intro');
  for(const [name,field] of Object.entries(profile.fields)){
    for(;;){
      const answer=await question(field.prompt);
      if(answer.toLowerCase()==='cancel')return {status:'cancelled'};
      if(field.repeat){
        if(!answer){if(field.required&&!values[name]?.length){show('此欄位不可留空。','warning');continue;}values[name]??=[];break;}
        values[name]??=[];if(values[name].length>=8){show('超過輸入數量上限。','warning');continue;}values[name].push(answer);continue;
      }
      if(!answer){if(field.required){show('此欄位不可留空。','warning');continue;}values[name]='';break;}
      try{values[name]=validateValue(profile,name,answer);break;}catch(error){show(error.message,'warning');}
    }
  }
  const checked=validateTemplateSelection({profileId:profile.id,inputs:values},[profile]);
  show(`本次設定：\nSession: ${sessionId}\nRuntime: ${profile.id}\n程式: ${checked.executable}\n參數: ${JSON.stringify(checked.args)}\n程序起始目錄: ${checked.cwd}`,'summary');
  const rechecked=validateTemplateSelection({profileId:profile.id,inputs:values},[profile]);
  if(!isDeepStrictEqual(checked,rechecked))throw Error('Profile 設定在確認期間改變。');
  return {status:'local_selection',sessionId,generation,...rechecked};
}
function startTemplateProfile(selection,profile,{spawnPty,env=process.env,cols=80,rows=25}={}){
  const checked=validateTemplateSelection(selection,[profile]);
  const {profileKind,profileId,workspace,access,readonly,inputs,args,executable,cwd,readiness,declared_context}=selection;
  if(!isDeepStrictEqual(checked,{profileKind,profileId,workspace,access,readonly,inputs,args,executable,cwd,readiness,...(declared_context!==undefined?{declared_context}:{})}))throw Error('Profile 啟動設定不一致。');
  const childEnv={...env};for(const name of Object.keys(childEnv))if(/^SHARED_TERMINAL_(?:.*(?:KEY|TOKEN|SECRET)|NEW_ID)$/i.test(name))delete childEnv[name];
  const launch=spawnPty??((...args)=>require('node-pty').spawn(...args));
  return {profileId:profile.id,ready:false,terminal:launch(checked.executable,checked.args,{cwd:checked.cwd,cols,rows,env:childEnv})};
}
module.exports={normalizeTemplate,validateTemplateSelection,setupTemplateProfile,startTemplateProfile,renderArgs};
