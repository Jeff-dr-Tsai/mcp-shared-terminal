# Profile templates

The default configuration is `scripts/profiles.json`. The `SHARED_TERMINAL_PROFILES` environment variable can point to another absolute file path. Restart the server after edits.

```json
{
  "profiles": [
    {
      "id": 0,
      "name": "default",
      "type": "tui",
      "command": "pwsh",
      "args": [],
      "required": {},
      "optional": {}
    },
    {
      "id": 3,
      "name": "example-tui",
      "type": "tui",
      "command": "my-tui.exe",
      "args": [
        "open",
        { "repeat": "sources", "args": ["--input", "${item}"] },
        { "when": "label", "args": ["--label", "${label}"] },
        "${extra...}"
      ],
      "cwd": "${location}",
      "required": {
        "location": { "prompt": "Working directory: " }
      },
      "optional": {
        "sources": { "prompt": "Source, one at a time (blank to finish): " },
        "label": { "prompt": "Optional label: " },
        "extra": { "prompt": "Additional arguments: " }
      }
    }
  ]
}
```

`my-tui.exe` is illustrative; replace it and its arguments with an installed program and the syntax it supports. JSON permits no comments or trailing commas.

## Top-level profile fields

| Field | Meaning |
|---|---|
| `id` | Unique nonnegative integer used in the local menu. |
| `name` | Unique lowercase name, 1–64 characters, starting with a letter or digit; remaining characters may include lowercase letters, digits and hyphens. |
| `type` | `tui`, the generic template type for all programs. |
| `command` | Required program name on `PATH` or absolute executable path. |
| `args` | Array of literal strings, substitutions and conditional/repeated groups, in argument order. Required even if empty. |
| `cwd` | Optional initial working directory; absolute and existing, possibly containing single-value placeholders. Omitted or an empty literal means the user's home directory. An input-expanded empty string is invalid. |
| `required` | Object mapping input names to prompt objects; use `{}` when no inputs are needed. |
| `optional` | Same format as `required`, but a blank response is accepted; use `{}` when no inputs are needed. |

The `profiles` array supports up to 32 entries. PowerShell uses the same template as any other program. Older `powershell`, `sandbox-tui` and `ai-agent-tui` formats are no longer accepted; migrate them to `tui`, specifying `command`, `args`, `required` and `optional` as in the example. The default profile uses `pwsh` from PATH and starts in the user's home directory when `cwd` is omitted.

## Inputs and substitutions

Each `required` or `optional` property is a named text input containing a nonempty `prompt` string. Field names start with an ASCII letter or `_` and continue with ASCII letters, digits or `_` (maximum 64 characters). `item`, `__proto__`, `constructor` and `prototype` are reserved. Names cannot be repeated across the two objects. Up to 32 fields are supported; prompts are at most 512 characters. No per-field `type` or `choices` is required.

Fields are asked in declaration order: required first, then optional. Responses are trimmed. A blank required response asks again; a blank optional response represents an empty value. Enter `cancel` (case-insensitive) to cancel setup rather than submit a value.

In `args`, `${name}` substitutes one input into **one argument**, even if it contains spaces. A token containing an empty optional input is omitted. For example, `"--conversation=${session}"` is omitted entirely when `session` is blank. A separate literal `"--conversation"` would remain; use a conditional group when the flag and value must be omitted together.

Inputs are passed as program arguments. They are not evaluated as PowerShell or other shell expressions. `cwd` can use single-value placeholders, but cannot use repeated or spread values. Paths and application-specific values are validated by the target program, except that `cwd` itself must resolve to an existing absolute directory.

## Optional group: `when`

```json
{ "when": "label", "args": ["--label", "${label}"] }
```

The `args` strings are emitted in order only when the referenced field has a value. `when` can reference a defined required or optional field. A group contains 1–16 string tokens and cannot contain another group.

## Repeated inputs: `repeat` and `${item}`

```json
{ "repeat": "sources", "args": ["--input", "${item}"] }
```

`sources` must be declared in `required` or `optional`. Referencing it in a `repeat` group makes the local UI ask for one item at a time; a blank response finishes the list. A required list needs at least one item, while an optional list may be empty. Each field holds at most eight items.

For inputs `first file.txt`, `second.txt`, the example produces four arguments: `--input`, `first file.txt`, `--input`, `second.txt`. A token such as `--input=${item}` produces one argument per item. Values are not split by commas or globally deduplicated. The target program may interpret their content itself.

Several repeated fields and groups can be used in a profile. Each group expands its full list in `args` order; groups do not zip values or create a Cartesian product. A group may reference ordinary scalar fields as well as `${item}`. It may contain 1–16 strings; nested `repeat` or `when` groups are not supported. Use `${sources...}` to emit the list items as individual arguments without an automatic flag. A repeated field cannot be used as scalar `${sources}` or in `cwd`. `repeat` is general and does not require MXCShell.

## Multiple arguments: `${name...}`

When a scalar input is expanded as the entire token `"${extra...}"`, its text is split using the implemented Windows-style argument parser. For example, `--mode fast --title "two words"` becomes four arguments: `--mode`, `fast`, `--title`, `two words`. Double quotes group text; an unclosed double quote is an error. Shell operators are not executed. If the first parsed word matches the configured executable's basename (case-insensitive, ignoring `.exe`), that first word is removed.

When the field is repeated, `"${sources...}"` emits each collected value as one argument, without parsing each item again. A spread placeholder cannot be embedded within a larger token. An empty optional value emits nothing.

## Limits and behavior

- A template can define at most 128 top-level `args` entries; expansion produces at most 256 arguments. Individual input values and argument strings are limited to 8192 JavaScript string units; the combined JSON encoding of inputs and expanded arguments is limited to 64 KiB.
- A repeated input has at most eight items; each local answer is a single line. Additional MCP schema limits can apply to activation payloads.
- The program must support the emitted argument form. The template does not automatically combine values into CSV, infer a program's accepted flags, or validate application-specific permissions.
- `command` is launched directly through a PTY, not as a PowerShell command line. Compatibility with `.cmd` and `.bat` launchers as `command` has not been verified.
- For general `tui` profiles, `cwd` determines the process starting directory and does not confine access. Shared Terminal reports process start only; it does not verify an application's internal readiness.
- MXCShell is independent and optional. Its example uses the same generic template, including `repeat` for references. With `--verify-worker`, Shared Terminal creates a per-session readiness pipe and supplies its arguments to the same MXCShell process. The former `readiness` field is no longer accepted.
- Configured inputs and arguments are included in activation data returned to the MCP client. Do not enter API keys, tokens or passwords through profile prompts.

## MXCShell example

The supplied `mxcshell` profile integrates [MXCShell](https://github.com/Jeff-dr-Tsai/mxcshell)'s workspace sandbox and access controls. Install a version supporting `--verify-worker` independently, replace the example `command` with its absolute executable path, and deploy its Worker in the same directory. The template asks for `location`, `access` and optional repeated `references`, then builds arguments in this form:

```text
mxcshell.exe open --workspace <location> --access <ro-or-rw> --readonly <reference-1> --readonly <reference-2> --verify-worker
```

Each reference is entered on its own line; a blank line finishes the list. Omitting references produces no `--readonly` arguments. The example maps the workspace, access mode and repeated references to input field names:

```json
"declared_context": { "workspace": "location", "access": "access", "readonly": "references" }
```

`workspace` and `access` must refer to required scalar fields; `readonly` is optional and, when specified, must refer to a repeated field. These are field names, not paths. Shared Terminal checks the expanded arguments against those inputs and binds the readiness report to the same process. The verified mode accepts only `open`, `--workspace`, `--access`, `--readonly` and `--verify-worker`; duplicate or other options are rejected.

After a successful check, the activation `workspace` is the checked Worker workspace and `cwd` remains the Controller's starting directory. The `worker` object reports its workspace, access mode, references, `mxc-processcontainer` and `worker_health_challenge`. Failure, timeout or process exit keeps remote input closed. The result relies on trusted Controller and Worker executables and trusted same-account processes. It records one health round trip, not independent proof of OS enforcement or all subsequent operations; the Controller remains on the host. Without a separately configured sandbox, an agent may have the full permissions of the Windows user. Installing MXCShell does not sandbox other profiles. Omitting `--verify-worker` returns to process-start-only behavior.

See [the sample configuration](../scripts/profiles.json) for PowerShell, MXCShell and `agy` profiles.

`activate_terminal` requires approval through a local Windows notification before remote input is enabled. Denial, dismissal, timeout and notification failure leave the session closed to remote input. Client-side approval policies still apply separately; see the [README](../README_en.md) for installation and trust boundaries.
