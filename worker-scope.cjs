'use strict';
const fs=require('node:fs');
const path=require('node:path');
function directory(value){
  if(typeof value!=='string'||!path.isAbsolute(value)||(process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(value)))throw Error('Directory must be an absolute local path.');
  if(value.split(/[\\/]/).some(part=>part==='.'||part==='..'))throw Error('Directory must not contain dot segments.');
  if(process.platform==='win32')for(const part of value.slice(path.parse(value).root.length).split(/[\\/]/).filter(Boolean)){
    const device=part.split('.')[0].trimEnd().toUpperCase();
    if(/[<>:"|?*\x00-\x1f]/.test(part)||/[. ]$/.test(part)||/^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/.test(device))throw Error('Unsupported directory name.');
  }
  const full=path.resolve(value);
  if(full.toLowerCase()===path.parse(full).root.toLowerCase())throw Error('Drive root is not supported.');
  for(let current=full;;current=path.dirname(current)){
    const stat=fs.lstatSync(current);if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Directory must not contain links or junctions.');
    const parent=path.dirname(current);if(parent===current)break;
  }
  const resolved=fs.realpathSync(full);if(resolved.toLowerCase()!==full.toLowerCase())throw Error('Directory resolved to a different path.');
  return resolved;
}
function contains(root,child){const relative=path.relative(root,child);return relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep));}
function validateSelection({workspace,access,readonly},deploymentDirectory){
  if(!['ro','rw'].includes(access)||!Array.isArray(readonly)||readonly.length>8)throw Error('Invalid Worker scope.');
  const root=directory(workspace),deployment=directory(deploymentDirectory),references=readonly.map(directory);
  if(access==='rw'&&contains(root,deployment))throw Error('Writable workspace contains runtime deployment.');
  if(references.some(reference=>contains(root,reference)||contains(reference,root)))throw Error('References overlap the workspace.');
  if(new Set(references.map(value=>value.toLowerCase())).size!==references.length)throw Error('Duplicate reference directory.');
  return {workspace:root,access,readonly:references};
}
module.exports={validateSelection};
