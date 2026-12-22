param([Parameter(Mandatory)][string]$Name)
$ErrorActionPreference='Stop'
if($Name -cnotmatch '^mxcshell-ready-[a-f0-9]{32}$'){throw 'Invalid local readiness pipe name.'}
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
public static class LocalReadyPipe {
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint clientPid);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern bool GetNamedPipeClientComputerName(IntPtr pipe, StringBuilder name, uint bytes);
    public static void Run(string name) {
        var options=PipeOptions.CurrentUserOnly | PipeOptions.FirstPipeInstance | PipeOptions.Asynchronous;
        using var pipe=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,options,65536,65536);
        _=Task.Run(()=>{try{Console.OpenStandardInput().ReadByte();pipe.Dispose();}catch{}});
        Console.Out.WriteLine("{\"type\":\"ready\"}");
        Console.Out.Flush();
        pipe.WaitForConnection();
        if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle.DangerousGetHandle(),out uint pid)) throw new IOException("Cannot identify the pipe client.");
        var machine=new StringBuilder(256);
        var hasRemoteName=GetNamedPipeClientComputerName(pipe.SafePipeHandle.DangerousGetHandle(),machine,(uint)(machine.Capacity*2));
        var hostError=hasRemoteName ? 0 : Marshal.GetLastWin32Error();
        // ERROR_PIPE_LOCAL (229) is the local-client case. A returned name or
        // any other failure is remote or indeterminate and must be rejected.
        if(hasRemoteName || hostError!=229)throw new IOException("Readiness pipe client is remote or indeterminate.");
        using var bytes=new MemoryStream();
        while(true){
            int next=pipe.ReadByte();
            if(next<0)throw new EndOfStreamException("Readiness message ended prematurely.");
            if(next=='\n')break;
            if(bytes.Length>=65536)throw new IOException("Readiness message exceeds limit.");
            bytes.WriteByte((byte)next);
        }
        var payload=new UTF8Encoding(false,true).GetString(bytes.ToArray());
        var ack=Encoding.UTF8.GetBytes("{\"type\":\"ack\"}\n");
        pipe.Write(ack,0,ack.Length);pipe.Flush();
        Console.Out.WriteLine(JsonSerializer.Serialize(new {type="message",clientPid=pid,local=true,payload}));
        Console.Out.Flush();
    }
}
'@
[LocalReadyPipe]::Run($Name)
