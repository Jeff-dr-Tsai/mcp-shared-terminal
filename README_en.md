# MCP Shared Terminal

[繁體中文](README.md) | English

An experimental Windows terminal bridge that lets a person and MCP-connected AI agents interact through the same visible terminal. The goal is to make agent-to-agent collaboration observable: one agent can work in an interactive CLI while another reads the screen, sends follow-up input, and collaborates with the person at the keyboard.

Shared Terminal starts locally configured programs in Windows Terminal tabs and exposes session-specific MCP tools. It supports multiple independent terminal sessions, a rendered screen snapshot that avoids repeating TUI redraws, and cursor-based reads. Profile examples include PowerShell, a separately installed MXCShell, and an `agy`-based Antigravity CLI. See [Profile templates](docs/profile-template.md) for every supported setting and examples, including repeated inputs. [繁體中文模板說明](docs/profile-template-guide.md) is also available.

> **Security warning:** Shared Terminal is not a sandbox. When an agent controls an unrestricted PowerShell or another unsandboxed program, it may gain the full permissions of the Windows user running it, including the ability to read, change or delete files and run programs. This can be dangerous. Connect only trusted clients and use a separately configured sandbox when you need to restrict an agent's access.
>
> The optional MXCShell profile can perform a one-time Worker health check at startup. This does not prove isolation for every subsequent operation; the Controller still runs on the host. MXCShell must be installed and configured independently. The default PowerShell and other profiles do not become sandboxed just because MXCShell is installed. Do not put secrets in profile prompts or terminal commands: clients may receive terminal content, entered values and expanded arguments.

## How collaboration works

1. An MCP client calls `open_terminal`. A local Windows Terminal tab opens, and the person selects a profile and supplies its inputs.
2. Shared Terminal starts the configured program and returns `AWAITING_APP_ACTIVATION`. The client calls `activate_terminal` with the exact returned `activation` object, triggering a local Windows notification. Remote reads and input remain blocked unless the person selects “核准一次” (Approve once); denial, dismissal, timeout or notification failure does not activate the session.
3. The person and authorized clients can interact with that session. Use `read_terminal` with `view: "screen"` for the rendered visible screen, or `view: "history"` for bounded raw PTY output. Keep each reader's `next_cursor` separately and use `sessionId` to select a session.
4. `list_terminals`, `terminal_status` and `close_terminal` manage sessions. Up to eight concurrent sessions share a dedicated Windows Terminal window, each in its own tab.

For multiple agents to see the same session, they must reach **the same running Shared Terminal MCP server instance**. Independently starting `node server.cjs` in separate MCP clients creates separate in-memory session collections. Whether a shared transport permits multiple clients and how it authenticates them depends on that transport. This project does not automatically connect agents to one another or infer that an AI turn has completed.

## Requirements

- Windows with Windows Terminal (`wt.exe`) and PowerShell 7 (`pwsh.exe`) on `PATH`.
- Node.js 22 or later and npm; development tests were run with Node.js 24. Native `node-pty` installation may require a compatible Windows build environment.
- Programs used by enabled profiles installed separately and available on `PATH` (or configured with an absolute executable path). MXCShell and `agy` are optional.
- An MCP client that can launch a local stdio server.

## Install and connect

In PowerShell, from this project directory:

```powershell
npm ci
pwsh -NoProfile -File ./scripts/Install-ActivationToast.ps1
npm test
npm run check:mcp
```

The install script downloads and verifies BurntToast 1.1.0 in this project's `.private` directory; it does not install a global module. Windows notifications and an interactive desktop must be available: activation fails closed if the module is missing or notifications are disabled. `check:mcp` performs a stdio initialize and tool-list handshake without opening a terminal. To connect a local stdio MCP client, configure its command as `node` and its argument as the **absolute path** to `server.cjs`, for example:

```json
{
  "command": "node",
  "args": ["C:/path/to/mcp-shared-terminal/server.cjs"]
}
```

The exact configuration wrapper depends on the MCP client. `server.cjs` loads `scripts/profiles.json` by default. Set `SHARED_TERMINAL_PROFILES` to an absolute path to use another profile file. Restart the MCP server after changing it.

Refresh your MCP client's tool list after changing the server. Configure its write-action confirmation policy as appropriate. Whether a confirmation is shown is determined by the client policy, not guaranteed by the server.

## Profiles

Before starting the server, edit `scripts/profiles.json` to suit your needs. Except for the `default` profile, the entries below are examples that you can modify or remove; you do not need to install programs for profiles you do not use.

If you use an older configuration, migrate `powershell`, `ai-agent-tui`, or `sandbox-tui` profiles to the `tui` template; those legacy formats are no longer supported. See [Profile templates](docs/profile-template.md) for migration details.

- `default` opens PowerShell. It uses the current Windows user's permissions.
- `mxcshell` is a `tui` template for [MXCShell](https://github.com/Jeff-dr-Tsai/mxcshell). The example's `--verify-worker` requires an absolute `command` path to an MXCShell build that supports verification; deploy its Worker as instructed by MXCShell. Successful startup reports the checked Worker workspace and one-time health result. See [Profile templates](docs/profile-template.md).
- `google-antigravity-cli` illustrates an `agy` interactive CLI. It asks for a working directory and optional startup arguments; leave the latter blank to start `agy` without arguments. Verify the command and flags against your installed CLI.

The template controls the program and initial arguments, not what the program does afterward. `cwd` sets the initial working directory and is not an access-control boundary. See [Profile templates](docs/profile-template.md) for placeholders, optional groups, `repeat`, limits, working directories, and migration details.

## Reading and limitations

- A `screen` cursor pages the **visible screen**, not the whole answer. `changed: false` means the snapshot is unchanged; it does not mean the task is finished. Long answers can scroll away. Use an appropriate external file workflow for complete reports.
- A `history` cursor pages retained raw PTY data, including control sequences and redraws. If data has been evicted, `gap: true` indicates a discontinuity; `has_more` refers to the current view only. Cursor values are scoped to session, epoch and view.
- `read_artifact` is currently disabled. No task-completion event or agent-specific activity detection is provided. `send_line` accepts one line per call, not arbitrary control-key sequences.
- Each session is started by a locally configured profile. Most profiles only confirm process startup; an MXCShell profile using `--verify-worker` additionally requires a one-time Worker health check. Neither establishes that an application or agent has completed its task.

## Trust model

The local controller trusts processes running as the same Windows account. Any client able to invoke the MCP server may request activation, but every activation also requires approval through a local Windows notification. A notification waits up to 45 seconds; requests from multiple sessions are displayed one at a time. Closing a terminal or cancelling a request prevents a late approval. The notification shows the profile and operation; the local terminal setup summary shows the full configuration. Same-account programs and desktop automation remain inside the trust boundary. The server cannot prove that a person saw or clicked an App confirmation; an MCP client can apply a policy that asks, remembers, auto-approves, or denies. Confirmation does not itself sandbox the target program.

## Development and license

Run `npm test` for the included automated tests. Tests include synthetic MCP sessions and a Windows ConPTY process; they do not demonstrate a real ChatGPT confirmation or validate every third-party TUI.

Released under the [MIT License](LICENSE).
