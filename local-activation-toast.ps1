$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7 -or -not [Environment]::UserInteractive) { throw 'Interactive PowerShell 7 is required.' }
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$inputReader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.UTF8Encoding]::new($false), $false, 1024, $true)
$line = $inputReader.ReadLine()
if ($null -eq $line -or $line.Length -gt 4096) { throw 'Invalid approval request.' }
$request = $line | ConvertFrom-Json
if ($request.requestId -cnotmatch '^[a-f0-9]{32}$' -or $request.profile -cnotmatch '^[a-z0-9][a-z0-9-]{0,63}$' -or
    $request.timeoutMs -isnot [long] -or $request.timeoutMs -lt 1000 -or $request.timeoutMs -gt 60000) { throw 'Invalid approval request.' }
$manifest = Join-Path $PSScriptRoot '.private\approval-toast\BurntToast-1.1.0\BurntToast.psd1'
if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw 'Shared Terminal toast dependency is missing.' }
Import-Module -Name $manifest -ErrorAction Stop
$token = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$prefix = 'request=' + $request.requestId + '&token=' + $token + '&decision='
$escape = { param($value) [Security.SecurityElement]::Escape([string]$value) }
$approve = & $escape ($prefix + 'approve')
$deny = & $escape ($prefix + 'deny')
$body = & $escape ($prefix + 'body')
$message = & $escape ('Profile: ' + $request.profile + ' 執行 activate_terminal')
$xml = @"
<toast duration="long" launch="$body">
  <visual><binding template="ToastGeneric">
    <text>Shared Terminal · 啟用核准</text>
    <text>$message</text>
  </binding></visual>
  <actions>
    <action content="核准一次" arguments="$approve" activationType="foreground" />
    <action content="拒絕" arguments="$deny" activationType="foreground" />
  </actions>
  <audio silent="true" />
</toast>
"@
$manager = [Microsoft.Toolkit.Uwp.Notifications.ToastNotificationManagerCompat]
$document = [Windows.Data.Xml.Dom.XmlDocument]::new(); $document.LoadXml($xml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($document)
$toast.Tag = 'st-' + $request.requestId.Substring(0, 12); $toast.Group = 'shared-terminal'
$toast.ExpirationTime = [DateTimeOffset]::Now.AddMilliseconds($request.timeoutMs)
$source = 'SharedTerminalApproval-' + $request.requestId
$registered = @(); $decision = 'timeout'; $clock = [Diagnostics.Stopwatch]::StartNew()
$cancelTask = $inputReader.ReadLineAsync()
try {
    foreach ($entry in @(@('Activated', $source), @('Dismissed', ($source + '-Dismissed')), @('Failed', ($source + '-Failed')))) {
        Register-ObjectEvent -InputObject $toast -EventName $entry[0] -SourceIdentifier $entry[1] | Out-Null
        $registered += $entry[1]
    }
    $notifier = $manager::CreateToastNotifier()
    if ($notifier.Setting.ToString() -cne 'Enabled') { throw 'Windows notifications are disabled.' }
    $notifier.Show($toast)
    while ($clock.ElapsedMilliseconds -lt $request.timeoutMs) {
        if ($cancelTask.IsCompleted) { $decision = 'cancelled'; break }
        $event = Get-Event -ErrorAction SilentlyContinue | Where-Object { $_.SourceIdentifier -in $registered } | Select-Object -First 1
        if ($null -eq $event) { Start-Sleep -Milliseconds 50; continue }
        Remove-Event -EventIdentifier $event.EventIdentifier
        if ($event.SourceIdentifier -ceq ($source + '-Failed')) { $decision = 'failed'; break }
        if ($event.SourceIdentifier -ceq ($source + '-Dismissed')) {
            try {
                $dismissal = [WinRT.CastExtensions]::As[Windows.UI.Notifications.ToastDismissedEventArgs](@($event.SourceArgs)[-1])
                if ($dismissal.Reason.ToString() -ceq 'UserCanceled') { $decision = 'dismissed'; break }
            } catch { $decision = 'failed'; break }
            continue
        }
        try { $argument = ([WinRT.CastExtensions]::As[Windows.UI.Notifications.ToastActivatedEventArgs](@($event.SourceArgs)[-1])).Arguments }
        catch { $decision = 'failed'; break }
        if ($clock.ElapsedMilliseconds -ge $request.timeoutMs) { break }
        if ($argument -ceq ($prefix + 'approve')) { $decision = 'approve'; break }
        if ($argument -ceq ($prefix + 'deny')) { $decision = 'deny'; break }
        if ($argument -ceq ($prefix + 'body') -and $clock.ElapsedMilliseconds -lt $request.timeoutMs) { $notifier.Show($toast) }
    }
    if ($clock.ElapsedMilliseconds -ge $request.timeoutMs) { $decision = 'timeout' }
    [Console]::Out.WriteLine((@{ requestId=$request.requestId; decision=$decision } | ConvertTo-Json -Compress))
} finally {
    foreach ($entry in $registered) {
        Unregister-Event -SourceIdentifier $entry -ErrorAction SilentlyContinue
        Get-Event -SourceIdentifier $entry -ErrorAction SilentlyContinue | Remove-Event -ErrorAction SilentlyContinue
    }
    try { $manager::History.Remove($toast.Tag, $toast.Group) } catch { }
}
