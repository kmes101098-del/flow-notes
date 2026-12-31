# 用 Windows 內建的編譯器產生 FlowNotes.exe
$ErrorActionPreference = 'Stop'
$net = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$out = Join-Path $PSScriptRoot 'FlowNotes.exe'
$ico = Join-Path $PSScriptRoot 'FlowNotes.ico'

# 把網頁的 PNG 圖示包成 ICO
$png = [IO.File]::ReadAllBytes((Join-Path $PSScriptRoot '..\docs\icon-192.png'))
$w = New-Object IO.BinaryWriter([IO.File]::Create($ico))
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte[]](192, 192, 0, 0)); $w.Write([uint16]1); $w.Write([uint16]32)
$w.Write([uint32]$png.Length); $w.Write([uint32]22); $w.Write($png); $w.Close()

$refs = 'WindowsBase', 'PresentationCore', 'PresentationFramework' | ForEach-Object { "/r:$net\WPF\$_.dll" }
$refs += 'System.Xaml', 'System.Security', 'System.Web.Extensions', 'Microsoft.CSharp', 'System.Core' | ForEach-Object { "/r:$net\$_.dll" }
& "$net\csc.exe" /nologo /codepage:65001 /target:winexe /optimize /platform:x64 "/win32icon:$ico" "/out:$out" $refs (Join-Path $PSScriptRoot 'FlowNotes.cs')
if ($LASTEXITCODE) { throw '編譯失敗' }
Write-Output "完成：$out"
