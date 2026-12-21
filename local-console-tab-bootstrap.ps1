param(
    [Parameter(Mandatory)][string]$NodePath,
    [Parameter(Mandatory)][string]$OwnerPath,
    [Parameter(Mandatory)][string]$PipeName,
    [Parameter(Mandatory)][string]$TerminalPath,
    [Parameter(Mandatory)][string]$TabTitle
)
$ErrorActionPreference='Stop'
if ($PipeName -notmatch '^shared-terminal-tab-[a-f0-9]{32}$') { throw 'Invalid terminal tab pipe name.' }
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Threading;
using System.Threading.Tasks;
public static class SharedTerminalTabRelay {
    public static int Run(string node, string relay, string owner, string pipeName, string terminal, string title) {
        using var gate = new Mutex(false, @"Local\SharedTerminal-Window-Launch");
        bool held = false;
        try {
            try { held = gate.WaitOne(TimeSpan.FromSeconds(30)); }
            catch (AbandonedMutexException) { held = true; }
            if (!held) throw new Exception("Timed out waiting to open a Shared Terminal tab.");
            using var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1,
                PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            var info = new ProcessStartInfo(terminal) { UseShellExecute = false };
            foreach (var arg in new[] { "-w", "SharedTerminal", "new-tab", "--title", title, node, relay, pipeName, owner })
                info.ArgumentList.Add(arg);
            using var launch = Process.Start(info) ?? throw new Exception("Unable to start Windows Terminal.");
            if (!pipe.WaitForConnectionAsync().Wait(TimeSpan.FromSeconds(20))) throw new Exception("Windows Terminal tab did not connect.");
            gate.ReleaseMutex(); held = false;
            var input = Console.OpenStandardInput();
            var output = Console.OpenStandardOutput();
            var upstream = input.CopyToAsync(pipe);
            var downstream = pipe.CopyToAsync(output);
            Task.WhenAny(upstream, downstream).GetAwaiter().GetResult();
            return 0;
        } finally {
            if (held) gate.ReleaseMutex();
        }
    }
}
'@
$relayPath=Join-Path $PSScriptRoot 'local-console-tab-relay.cjs'
exit [SharedTerminalTabRelay]::Run($NodePath,$relayPath,$OwnerPath,$PipeName,$TerminalPath,$TabTitle)
