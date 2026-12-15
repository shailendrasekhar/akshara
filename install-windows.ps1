# Add Akshara to the Start menu for the current user (no admin needed).
#   powershell -ExecutionPolicy Bypass -File install-windows.ps1            Start menu
#   powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Desktop   also a desktop shortcut
#   powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Uninstall
# The shortcut runs main.py from this folder with its uv environment, without
# a console window, so keep the folder where it is. Output goes to akshara.log
# next to the database (~\.local\share\akshara).

param([switch]$Desktop, [switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$APP_ID = 'Akshara.Reader'   # must match APP_ID in main.py
$links = @(
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'Akshara.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Akshara.lnk')
)

if ($Uninstall) {
    $links | Where-Object { Test-Path $_ } | ForEach-Object { Remove-Item $_ }
    Write-Host 'Removed the Akshara shortcuts. The app folder and your library are untouched.'
    exit 0
}

# Make sure the environment exists and matches uv.lock.
$uv = (Get-Command uv -ErrorAction SilentlyContinue).Source
if (-not $uv) { $uv = Join-Path $env:LOCALAPPDATA 'Programs\uv\uv.exe' }
if (-not (Test-Path $uv)) { throw 'uv not found. Install it from https://docs.astral.sh/uv/' }
& $uv sync --project $root
if ($LASTEXITCODE) { throw 'uv sync failed' }

$pythonw = Join-Path $root '.venv\Scripts\pythonw.exe'
$icon = Join-Path $root 'resources\icons\akshara.ico'

# Windows reads a shortcut's app ID from its property store; WScript.Shell can't set it.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ShortcutAppId {
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PropertyKey { public Guid fmtid; public uint pid; }
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PropVariant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr ptr; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropVariant value);
        void SetValue(ref PropertyKey key, ref PropVariant value);
        void Commit();
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHGetPropertyStoreFromParsingName(string path, IntPtr bindCtx, int flags,
        ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);

    static PropertyKey AppIdKey() {
        return new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    }
    static IPropertyStore Open(string path, int flags) {
        Guid iid = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, flags, ref iid, out store);
        return store;
    }
    public static void Set(string lnk, string appId) {
        IPropertyStore store = Open(lnk, 2 /* GPS_READWRITE */);
        try {
            PropertyKey key = AppIdKey();
            PropVariant value = new PropVariant { vt = 31 /* VT_LPWSTR */, ptr = Marshal.StringToCoTaskMemUni(appId) };
            try { store.SetValue(ref key, ref value); store.Commit(); }
            finally { Marshal.FreeCoTaskMem(value.ptr); }
        } finally { Marshal.ReleaseComObject(store); }
    }
    public static string Get(string lnk) {
        IPropertyStore store = Open(lnk, 0 /* GPS_DEFAULT */);
        try {
            PropertyKey key = AppIdKey();
            PropVariant value;
            store.GetValue(ref key, out value);
            string s = value.vt == 31 ? Marshal.PtrToStringUni(value.ptr) : null;
            PropVariantClear(ref value);
            return s;
        } finally { Marshal.ReleaseComObject(store); }
    }
}
'@

$shell = New-Object -ComObject WScript.Shell
$wanted = if ($Desktop) { $links } else { $links[0] }
foreach ($path in $wanted) {
    $lnk = $shell.CreateShortcut($path)
    $lnk.TargetPath = $pythonw
    $lnk.Arguments = '"' + (Join-Path $root 'main.py') + '"'
    $lnk.WorkingDirectory = $root
    $lnk.IconLocation = "$icon,0"
    $lnk.Description = 'PDF reader with text-to-speech'
    $lnk.Save()
    [ShortcutAppId]::Set($path, $APP_ID)
    if ([ShortcutAppId]::Get($path) -ne $APP_ID) { throw "Could not set the app ID on $path" }
}

Write-Host 'Added Akshara to the Start menu; right-click it there to pin it to Start or the taskbar.'
if ($Desktop) { Write-Host 'Added a desktop shortcut.' }
