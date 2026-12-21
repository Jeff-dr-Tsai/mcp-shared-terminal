'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MAX_REFERENCES = 8;
function directory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value))) throw new Error('請輸入本機磁碟的絕對目錄路徑。');
  if (value.split(/[\\/]/).some(part => part === '.' || part === '..')) throw new Error('目錄路徑不得包含 . 或 ..。');
  if (process.platform === 'win32') {
    const tail = value.slice(path.parse(value).root.length);
    for (const part of tail.split(/[\\/]/).filter(Boolean)) {
      const device = part.split('.')[0].trimEnd().toUpperCase();
      if (/[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
          /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/.test(device)) {
        throw new Error('目錄包含不受支援的 Windows 名稱。');
      }
    }
  }
  const full = path.resolve(value);
  if (full.toLowerCase() === path.parse(full).root.toLowerCase()) throw new Error('不可選擇磁碟根目錄。');
  for (let current = full;; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error('目錄不得包含連結或 junction。');
    if (!stat.isDirectory()) throw new Error('必須選擇已存在的目錄。');
    const parent = path.dirname(current);
    if (parent === current) break;
  }
  const resolved = fs.realpathSync(full);
  if (resolved.toLowerCase() !== full.toLowerCase()) throw new Error('目錄解析結果與選擇的路徑不同。');
  return resolved;
}
function contains(root, child) {
  const relative = path.relative(root, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}
function validateSelection({ workspace, access, readonly }, deploymentDirectory) {
  if (!['ro', 'rw'].includes(access)) throw new Error('存取模式必須是 ro 或 rw。');
  if (!Array.isArray(readonly) || readonly.length > MAX_REFERENCES) throw new Error('唯讀參考目錄數量不正確。');
  const root = directory(workspace);
  const deployment = directory(deploymentDirectory);
  const references = readonly.map(directory);
  if (access === 'rw' && contains(root, deployment)) throw new Error('可寫工作區不可包含 runtime 部署目錄。');
  if (references.some(reference => contains(root, reference) || contains(reference, root))) throw new Error('參考目錄不可與工作區重疊。');
  if (new Set(references.map(value => value.toLowerCase())).size !== references.length) throw new Error('參考目錄不可重複。');
  return { workspace:root, access, readonly:references };
}

// ask/show are local UI adapters. This function alone is not an IPC or an
// authorization boundary and must not be exposed to an MCP request handler.
async function runLocalAuthorization({ ask, show, sessionId, generation, deploymentDirectory, signal, confirmationMode='local' }) {
  if (typeof ask !== 'function' || typeof show !== 'function' ||
      typeof sessionId !== 'string' || !/^shared-ps-[a-zA-Z0-9]{6}$/.test(sessionId) ||
      typeof generation !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(generation) || !['local','app_tool'].includes(confirmationMode)) throw new Error('Invalid local authorization context.');
  const cancelled = () => ({ status:'cancelled' });
  const question = async text => {
    if (signal?.aborted) throw Object.assign(new Error('Cancelled'),{name:'AbortError'});
    const value = await ask(text, signal);
    if (signal?.aborted) throw Object.assign(new Error('Cancelled'),{name:'AbortError'});
    return value.trim();
  };
  try {
    show('Shared Terminal 本機工作區設定 — 遠端輸入尚未開放\nRuntime: MXCShell\n輸入 cancel 可取消。','intro');
    const workspace = await question('工作區絕對路徑：');
    if (!workspace || workspace.toLowerCase() === 'cancel') return cancelled();
    const access = (await question('存取模式（ro 或 rw）：')).toLowerCase();
    if (!access || access === 'cancel') return cancelled();
    const readonly = [];
    for (;;) {
      const reference = await question('唯讀參考目錄（留空完成，最多 8 個）：');
      if (reference.toLowerCase() === 'cancel') return cancelled();
      if (!reference) break;
      if (readonly.length === MAX_REFERENCES) throw new Error('唯讀參考目錄最多 8 個。');
      readonly.push(reference);
    }
    const selection = validateSelection({workspace,access,readonly}, deploymentDirectory);
    show(`${confirmationMode==='local'?'請確認本次設定':'本次設定，請在 ChatGPT 確認啟用'}：\nSession: ${sessionId}\nRuntime: MXCShell\n工作區: ${selection.workspace}\n存取模式: ${selection.access}\n唯讀參考: ${selection.readonly.length ? selection.readonly.join('；') : '無'}`,'summary');
    if(confirmationMode==='local'){
      const confirmation = await question('輸入 AUTHORIZE 確認本機授權；其他內容取消：');
      if (confirmation !== 'AUTHORIZE') return cancelled();
    }else show('本機設定已完成，接下來請回到 ChatGPT 確認啟用。','intro');
    const checked = validateSelection(selection, deploymentDirectory);
    if (JSON.stringify(checked) !== JSON.stringify(selection)) throw new Error('工作區設定在確認期間改變。');
    return Object.freeze({ status:confirmationMode==='local'?'local_confirmation':'local_selection', sessionId, generation, profileId:'mxcshell',
      workspace:checked.workspace, access:checked.access, readonly:Object.freeze(checked.readonly) });
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) return cancelled();
    throw error;
  }
}

module.exports = {runLocalAuthorization, validateSelection, MAX_REFERENCES};
