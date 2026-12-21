param(
    [Parameter(Mandatory)][string]$NodePath,
    [Parameter(Mandatory)][string]$OwnerPath,
    [switch]$HiddenForTest
)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
public static class LocalConsoleNative {
    [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AllocConsole();
    [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
    [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
public static class LocalConsoleRelay {
    public static int Run(Stream parentInput, Stream parentOutput, Stream parentError, string executable, string script) {
        var info=new ProcessStartInfo(executable) { UseShellExecute=false, RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true };
        info.ArgumentList.Add(script);
        using var child=Process.Start(info) ?? throw new Exception("Unable to start console owner.");
        _=Task.Run(async()=>{try{await parentInput.CopyToAsync(child.StandardInput.BaseStream);child.StandardInput.Close();}catch{}});
        var output=child.StandardOutput.BaseStream.CopyToAsync(parentOutput);
        var error=child.StandardError.BaseStream.CopyToAsync(parentError);
        child.WaitForExit();
        Task.WhenAll(output,error).GetAwaiter().GetResult();
        return child.ExitCode;
    }
}
'@
# Capture the inherited private pipes before attaching this helper to its own
# console. The helper does not alter the parent process's console attachment.
$parentInput=[Console]::OpenStandardInput()
$parentOutput=[Console]::OpenStandardOutput()
$parentError=[Console]::OpenStandardError()
[void][LocalConsoleNative]::FreeConsole()
if(-not [LocalConsoleNative]::AllocConsole()){throw 'Unable to create a local terminal.'}
$window=[LocalConsoleNative]::GetConsoleWindow()
if($window -eq [IntPtr]::Zero){throw 'Unable to find the local terminal window.'}
[void][LocalConsoleNative]::ShowWindow($window,$(if($HiddenForTest){0}else{1}))
$exitCode=[LocalConsoleRelay]::Run($parentInput,$parentOutput,$parentError,$NodePath,$OwnerPath)
exit $exitCode
