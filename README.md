# MCP Shared Terminal

繁體中文 | [English](README_en.md)

MCP Shared Terminal 是一個實驗性的 Windows 終端橋接工具，讓使用者與透過 MCP 連線的 AI Agent 能夠操作同一個可見終端。它的目標是讓 Agent 之間的協作過程可以被看見：一個 Agent 在互動式 CLI 中工作時，另一個 Agent 可以讀取畫面、傳送後續輸入，使用者也能從鍵盤參與。

Shared Terminal 會依本機 Profile 設定，在 Windows Terminal 頁籤中啟動程式，並提供對應 session 的 MCP 工具。它支援多個獨立 session、避免重複顯示 TUI 重繪內容的畫面快照，以及以 cursor 分頁讀取。範例 Profile 包含 PowerShell、需要另行安裝的 MXCShell，以及使用 `agy` 的 Antigravity CLI。所有設定與範例，包括重複輸入，請參閱 [Profile 模板說明](docs/profile-template-guide.md)；也提供 [英文模板說明](docs/profile-template.md)。

> **安全提醒：** Shared Terminal 本身不是 sandbox。當 Agent 操作未受限制的 PowerShell 或其他未受隔離的程式時，可能取得執行程式的 Windows 使用者完整權限，包括讀取、修改或刪除檔案，以及執行程式的能力，風險很高。請只連接信任的用戶端；需要限制 Agent 存取權限時，請另外設定 sandbox。
>
> 選用的 MXCShell Profile 可在啟動時驗證一次 Worker 健康往返。這不證明所有後續操作的隔離限制，Controller 仍在宿主執行。MXCShell 必須獨立安裝及設定；安裝它不會自動隔離 PowerShell 或其他 Profile。請勿在 Profile 提示或終端指令中輸入機密資料：用戶端可能會收到終端內容、輸入值及展開後的參數。

## 協作流程

1. MCP 用戶端呼叫 `open_terminal`，本機會開啟 Windows Terminal 頁籤，由使用者選擇 Profile 並輸入設定。
2. Shared Terminal 啟動設定的程式並回傳 `AWAITING_APP_ACTIVATION`。用戶端使用完整 `activation` 呼叫 `activate_terminal` 後，本機顯示 Windows 通知。按「核准一次」才開放遠端讀取與輸入；拒絕、關閉、逾時或通知無法顯示時不會啟用。
3. 使用者與已授權的用戶端可以操作該 session。呼叫 `read_terminal` 時，使用 `view: "screen"` 讀取渲染後的可見畫面，或使用 `view: "history"` 讀取有容量限制的原始 PTY 輸出。每個讀取者各自保存 `next_cursor`，並用 `sessionId` 指定 session。
4. 使用 `list_terminals`、`terminal_status` 和 `close_terminal` 管理 session。最多可同時建立 8 個 session，分別顯示在專用 Windows Terminal 視窗的不同頁籤中。

多個 Agent 若要看到同一個 session，必須連到 **同一個正在執行的 Shared Terminal MCP server 實例**。若不同 MCP 用戶端各自啟動 `node server.cjs`，它們會各自擁有獨立的記憶體內 session。共享的傳輸方式是否允許多個用戶端，以及如何驗證身分，取決於該傳輸方式。本專案不會自動連接不同 Agent，也不會推斷 AI 的一輪工作是否完成。

## 執行需求

- Windows，並將 Windows Terminal（`wt.exe`）和 PowerShell 7（`pwsh.exe`）加入 `PATH`。
- Node.js 22 以上及 npm；開發測試使用 Node.js 24。安裝原生 `node-pty` 時可能需要相容的 Windows 建置環境。
- 啟用的 Profile 所使用的程式需另外安裝，並加入 `PATH`，或設定可執行檔的絕對路徑。MXCShell 和 `agy` 都是選用的。
- 能啟動本機 stdio server 的 MCP 用戶端。

## 安裝與連線

在本專案目錄開啟 PowerShell，執行：

```powershell
npm ci
pwsh -NoProfile -File ./scripts/Install-ActivationToast.ps1
npm test
npm run check:mcp
```

安裝腳本會下載並驗證 BurntToast 1.1.0，安裝在本專案 `.private` 目錄，不會安裝全域模組。Windows 通知功能及互動式桌面必須可用；缺少模組或通知被停用時，遠端啟用會被拒絕。`check:mcp` 會執行 stdio 初始化及工具清單握手，不會開啟終端。若要連接本機 stdio MCP 用戶端，請將 command 設為 `node`，並將 `server.cjs` 的**絕對路徑**作為參數，例如：

```json
{
  "command": "node",
  "args": ["C:/path/to/mcp-shared-terminal/server.cjs"]
}
```

實際設定格式取決於 MCP 用戶端。`server.cjs` 預設載入 `scripts/profiles.json`；若要使用其他設定檔，可將 `SHARED_TERMINAL_PROFILES` 設為該檔案的絕對路徑。修改設定後請重新啟動 MCP server。

修改 server 後請重新整理 MCP 用戶端的工具清單，並依需求設定寫入操作的確認政策。是否顯示確認視窗由用戶端政策決定，server 無法保證。

## Profile

啟動 server 前，請依需求編輯 `scripts/profiles.json`。除了 `default` 預設 Profile 之外，其他項目都是範例，可以自行修改或刪除；不使用時也不需要安裝對應程式。

如果你使用舊版設定，請將 `powershell`、`ai-agent-tui` 或 `sandbox-tui` Profile 改成 `tui` 模板；這些舊格式已不再支援。遷移方式見 [Profile 模板說明](docs/profile-template-guide.md)。

- `default`：開啟 PowerShell，使用目前 Windows 使用者的權限。
- `mxcshell`：使用通用 `tui` 模板接入 [MXCShell](https://github.com/Jeff-dr-Tsai/mxcshell)。範例的 `--verify-worker` 要求將 `command` 改成支援該功能的 MXCShell 絕對路徑，並依 MXCShell 的說明部署 Worker。成功後回報核對過的 Worker 工作區與一次健康檢查結果；詳見[設定說明](docs/profile-template-guide.md)。
- `google-antigravity-cli`：使用 `agy` 互動式 CLI 的範例。它會詢問工作目錄和選填的啟動參數；後者留空時直接啟動 `agy`。請依實際安裝的 CLI 確認指令和旗標。

模板負責指定程式與初始參數，不控制程式啟動後的行為。`cwd` 只設定起始工作目錄，並非存取權限邊界。變數、選填群組、`repeat`、限制及工作目錄的詳細用法，請參閱 [Profile 模板說明](docs/profile-template-guide.md)。

## 讀取方式與限制

- `screen` cursor 分頁讀取的是**目前可見畫面**，不是完整回答。`changed: false` 只代表畫面快照沒有改變，不代表任務已完成。較長的回答可能捲出畫面；需要完整報告時，請使用適當的外部檔案交付方式。
- `history` cursor 分頁讀取保留下來的原始 PTY 資料，包含控制序列與重繪。如果資料已被淘汰，`gap: true` 表示紀錄有缺口；`has_more` 只代表目前檢視範圍是否還有資料。cursor 與 session、epoch 和 view 綁定。
- `read_artifact` 目前停用。系統不提供任務完成事件或特定 Agent 的活動偵測。`send_line` 每次接受一行文字，不接受任意控制按鍵序列。
- 每個 session 都由本機設定的 Profile 啟動。一般 Profile 只確認程序已啟動；使用 `--verify-worker` 的 MXCShell Profile 另外要求一次 Worker 健康檢查。這些檢查不代表應用程式或 Agent 的任務已完成。

## 信任範圍

本機控制程序信任以相同 Windows 帳號執行的程式。能呼叫此 MCP server 的用戶端都可能要求啟用 session；每次啟用還需要本機 Windows 通知核准。通知最多等待 45 秒，多個 session 的通知依序顯示；終端關閉或呼叫取消後不會接受延遲的核准。通知顯示 Profile 與操作名稱，完整設定可在本機終端的設定摘要查看。同帳號程式或桌面自動化仍在信任範圍內。server 無法證明使用者是否看到或點選 App 確認；MCP 用戶端的政策可能詢問、記住選擇、自動核准或拒絕。確認本身不會將目標程式放入 sandbox。

## 開發與授權

執行 `npm test` 可執行隨附的自動測試。測試包含模擬的 MCP session 和 Windows ConPTY 程序；它們不能證明真實 ChatGPT 確認視窗一定會出現，也不能驗證所有第三方 TUI。

本專案採用 [MIT License](LICENSE)。
