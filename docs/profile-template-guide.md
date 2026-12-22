# Profile 通用模板說明

Shared Terminal 預設使用 `scripts/profiles.json`，也可透過 `SHARED_TERMINAL_PROFILES` 指定其他絕對路徑。設定檔的根物件包含 `profiles` 陣列；每個項目是一個可供本機互動選擇的 Profile。修改後重新啟動 MCP server 才會載入新設定。刪除不用的 Profile 即可讓它不再出現在選單中；不使用 MXCShell 時不需要安裝它。

`id` 是不重複的非負整數，`name` 是不重複的小寫名稱，使用英數與連字號。新的一般互動程式建議使用 `type: "tui"`。以下的 `my-tui.exe` 是假設的程式名稱，請替換為自己實際安裝的程式及其參數：

```json
{
  "profiles": [
    {
      "id": 3,
      "name": "my-tui",
      "type": "tui",
      "command": "my-tui.exe",
      "args": [
        "open",
        { "repeat": "sources", "args": ["--input", "${item}"] },
        { "repeat": "labels", "args": ["--tag=${item}"] }
      ],
      "cwd": "${location}",
      "required": {
        "location": { "prompt": "工作目錄絕對路徑：" }
      },
      "optional": {
        "sources": { "prompt": "輸入來源（一次一個，留空完成）：" },
        "labels": { "prompt": "標籤（一次一個，留空完成）：" }
      }
    }
  ]
}
```

## 欄位與執行目錄

- `command` 是可執行程式名稱或絕對路徑；`args` 是依序傳入該程式的參數。Shared Terminal 直接啟動程式，不會把它們當作 PowerShell 命令執行。程式必須可由終端程序啟動；其他程式及其相依套件需要自行安裝。`.cmd`／`.bat` 作為 `command` 的相容性尚未驗證。
- `required` 與 `optional` 是變數名稱及文字提示；每個欄位只需設定 `prompt`。必填欄位不得留空，選填欄位可以留空。互動時輸入的前後空白會被移除，輸入 `cancel`（不分大小寫）會取消整個設定。
- `${location}` 等單值變數會在 Shared Terminal 中替換為一個參數。參數含空白不會因此拆成多個，也不會執行其中的 shell 語法。欄位名稱由英文字母、數字及底線組成，開頭須為英文字母或底線。
- `cwd` 可設為存在的絕對目錄，或由單值變數組成的路徑，例如 `"${location}"`。未設定 `cwd` 或設定為空字串時，以使用者主目錄啟動；若指定的模板展開成空字串，會因目錄無效而無法啟動。指定執行目錄本身不限制程式的檔案存取權限。

## 重複輸入：`repeat`

`repeat` 是通用的參數展開功能，與 MXCShell 或特定參數名稱無關。在 `args` 中宣告 `{"repeat":"欄位名稱","args":[...]}`，該欄位便改為一次詢問一筆，留空結束；每筆資料會各自展開一次 `args`，其中 `${item}` 代表目前這筆資料。

例如上面的 `sources` 輸入 `first file.txt`、`second.txt` 後留空，`labels` 輸入 `draft`、`review` 後留空，程式依序收到的參數是：

```text
open
--input
first file.txt
--input
second.txt
--tag=draft
--tag=review
```

`first file.txt` 是單一參數；`--tag=${item}` 則產生單一參數，例如 `--tag=draft`。這裡顯示的是參數內容，不是需要貼到 PowerShell 的命令。Shared Terminal 不會依逗號拆分文字，也不會自行刪除相同項目；接收的程式仍可能自行解讀參數內容。

同一個 Profile 可以有多個重複欄位；各個 `repeat` 區塊按 `args` 中的順序展開。選填重複欄位可以不輸入任何值，該區塊就不產生參數；必填重複欄位至少輸入一筆。每個欄位最多 8 筆。每個區塊的 `args` 可包含 1 至 16 個字串，也可引用其他單值欄位；目前不支援巢狀 `repeat`／`when` 或把多個重複欄位逐筆配對。目標程式仍須支援模板產生的參數形式；例如要求逗號清單的程式不會自動從多筆輸入組成清單。

一般 `tui` 不會因為使用 `repeat` 就驗證每筆是否是有效路徑、選項或程式可接受的值。若某個程式需要特別的驗證，必須另行實作或由該程式處理。`args` 最多設定 128 個頂層項目，展開後最多 256 個參數；單一輸入或參數長度上限為 8192，輸入與參數合併序列化後的 UTF-8 JSON 上限為 64 KiB。

## 其他參數寫法

- 將選填欄位作為一個參數：`"${label}"`。留空時不產生該參數；若旗標也要一起省略，可寫 `{"when":"label","args":["--label","${label}"]}`。
- 使用 `"${session...}"` 將單值輸入依 Windows 命令列格式拆成多個參數。若第一個詞與 `command` 是同一程式，會略去程式名稱。這仍是參數拆分，不會執行 shell 語法。上面的重複欄位也可使用 `"${sources...}"` 將每筆值展開成一個參數，但不會自動附加旗標。
- 設定檔的 `agy` 範例使用 `cwd: "${location}"`，選填 session 可留空、填入 `agy --conversation=...` 或只填入 `--conversation=...`。

## 程式啟動與 App 啟用

TUI 執行需要 Node.js、`node-pty`、畫面解析器及 Windows Terminal。一般 `tui` 僅確認程序已啟動，不代表 CLI 已登入、準備完成或處於沙箱中。不同 CLI 的參數、互動方式與相依套件仍須分別確認。

MXCShell Profile 可透過範例中的 `--verify-worker` 啟用一次 Worker 健康檢查。請將 `command` 換成支援該旗標的 [MXCShell](https://github.com/Jeff-dr-Tsai/mxcshell) 可執行檔絕對路徑，並將 Worker 放在它的同一個目錄。範例包含 `declared_context`，將工作區、模式與重複參考目錄對應到輸入欄位：

```json
"declared_context": { "workspace": "location", "access": "access", "readonly": "references" }
```

`workspace` 與 `access` 必須對應必填單值欄位，`readonly` 可以省略；有設定時必須對應 `repeat` 欄位。這些是欄位名稱，不是直接填入路徑。Shared Terminal 會將展開的參數與這些欄位核對，並為同一次程序啟動建立 ready pipe。只支援 `open`、`--workspace`、`--access`、`--readonly` 與 `--verify-worker`；重複或其他參數會遭拒絕。

驗證完成後，Activation 的 `workspace` 是核對過的 Worker 工作區，`cwd` 是 Controller 程序的起始目錄。`worker` 回報 `ro`／`rw`、唯讀參考、`mxc-processcontainer` 與 `worker_health_challenge`；驗證失敗、逾時或程序退出時不會開放遠端輸入。此結果依賴可信任的 Controller／Worker 執行檔及同帳號本機程式，只表示一次健康往返，不是對 OS 限制或所有後續操作的獨立證明。Controller 仍在宿主執行；未使用 sandbox 的程式可能擁有目前使用者的完整權限，安裝 MXCShell 不會自動隔離其他 Profile。移除 `--verify-worker` 後只確認程序啟動；舊的 `readiness` 欄位仍不支援。

`activate_terminal` 會顯示本機 Windows 通知，按「核准一次」後才開放遠端讀取及輸入；拒絕、取消、逾時或顯示失敗均不會啟用。用戶端也可依自身政策確認或拒絕，伺服器無法驗證是否點選用戶端的確認。啟動摘要、展開參數與輸入會包含在傳回用戶端的啟用資料中，請勿在 Profile 欄位輸入密碼或 API key。

所有程式都使用 `tui` 模板，PowerShell 也不例外。預設 Profile 的 `command` 是 `pwsh`、`args` 是空陣列；未設定 `cwd` 時從使用者主目錄啟動。舊版 `powershell`、`sandbox-tui` 和 `ai-agent-tui` 格式已不再支援，請改成 `tui`，並指定 `command`、`args`、`required` 和 `optional`；不需要互動欄位時使用空物件 `{}`。
