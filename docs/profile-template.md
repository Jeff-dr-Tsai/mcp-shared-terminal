# Profile templates

The default configuration is `scripts/profiles.json`. The `SHARED_TERMINAL_PROFILES` environment variable can point to another absolute file path. Restart the server after edits.

```json
{
  "profiles": [
    {
      "id": 0,
      "name": "default",
      "type": "powershell",
      "command": "",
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
| `type` | `tui` for the generic template, or `powershell` for the default shell. Legacy types described below remain supported. |
| `command` | Program name on `PATH` or absolute executable path. Required for `tui`; `powershell` may use an empty string to look for `pwsh`, then `powershell`. |
| `args` | For `tui`, an array of literal strings, substitutions and conditional/repeated groups, in argument order. Required even if empty. |
| `cwd` | Optional initial working directory for a `tui`; absolute and existing, possibly containing single-value placeholders. Omitted or an empty literal means the user's home directory. An input-expanded empty string is invalid. |
| `required` | For `tui`, an object mapping input names to prompt objects. For `powershell`, an empty object. |
| `optional` | Same format as `required`, but a blank response is accepted. For `powershell`, an empty object. |

The `profiles` array supports up to 32 entries. A PowerShell profile does not accept custom prompt fields. For backward compatibility `powershell` also accepts empty `required`/`optional` arrays. The legacy `sandbox-tui` and `ai-agent-tui` formats retain their older array-based requirements; new interactive programs should use `tui`.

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
- MXCShell is independent and optional. Its example uses the same generic template, including `repeat` for references. The former MXCShell-specific `readiness` field is no longer accepted: remove it from older profile files. Shared Terminal does not inject Worker verification flags.
- Configured inputs and arguments are included in activation data returned to the MCP client. Do not enter API keys, tokens or passwords through profile prompts.

## MXCShell example

The supplied `mxcshell` profile is optional and intended to integrate [MXCShell](https://github.com/Jeff-dr-Tsai/mxcshell)'s workspace sandbox and access controls. Without a separately configured sandbox, an agent operating PowerShell or another unrestricted program may have the full permissions of the Windows user running it. Install MXCShell independently, make `mxcshell.exe` available on `PATH`, and deploy its Worker as required by MXCShell. Its template asks for `location`, `access` and optional repeated `references`, then builds arguments in this form:

```text
mxcshell.exe open --workspace <location> --access <ro-or-rw> --readonly <reference-1> --readonly <reference-2>
```

Each reference is entered on its own line; a blank line finishes the list. Omitting references produces no `--readonly` arguments. Shared Terminal supplies these inputs as text: MXCShell is responsible for checking the values, starting its Worker and applying its own controls. Shared Terminal does not verify that isolation is active or applied correctly. If MXCShell is not installed, remove or skip that profile; other profiles remain available, but are not automatically sandboxed. This project neither bundles MXCShell nor requires it for the default PowerShell or `agy` profile.

See [the sample configuration](../scripts/profiles.json) for PowerShell, MXCShell and `agy` profiles.
