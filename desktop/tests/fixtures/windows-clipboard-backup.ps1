[CmdletBinding(DefaultParameterSetName = 'Text')]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Text')][string]$ExpectedText,
    [Parameter(Mandatory = $true, ParameterSetName = 'Base64')][string]$ExpectedTextBase64
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class WindowsClipboardBackup
{
    [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetOpenClipboardWindow();
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool EmptyClipboard();
    [DllImport("user32.dll", SetLastError = true)] static extern uint EnumClipboardFormats(uint format);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr copy);
    [DllImport("ole32.dll")] static extern IntPtr OleDuplicateData(IntPtr source, ushort format, uint flags);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr memory);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr memory);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr memory);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CopyEnhMetaFile(IntPtr handle, string file);
    [DllImport("gdi32.dll")] static extern bool DeleteEnhMetaFile(IntPtr handle);
    [DllImport("kernel32.dll")] static extern void SetLastError(uint error);

    static bool Open(IntPtr window, string phase)
    {
        const int timeoutMs = 5000;
        var elapsed = Stopwatch.StartNew();
        int error;
        do
        {
            if (OpenClipboard(window)) return true;
            error = Marshal.GetLastWin32Error();
            int remaining = timeoutMs - (int)elapsed.ElapsedMilliseconds;
            if (remaining <= 0) break;
            Thread.Sleep(Math.Min(50, remaining));
        }
        while (true);
        bool lockingWindow = GetOpenClipboardWindow() != IntPtr.Zero;
        string message = String.Format(
            "{0}: OpenClipboard failed after {1} ms (Win32 {2}; locking window reported: {3}).",
            phase, elapsed.ElapsedMilliseconds, error, lockingWindow);
        if (phase == "backup" && error == 5 && !lockingWindow)
        {
            Console.Error.WriteLine(message);
            return false;
        }
        throw new InvalidOperationException(message);
    }

    public static bool Run(string expectedText)
    {
        var copies = new List<KeyValuePair<uint, IntPtr>>();
        int restored = 0;
        var window = new NativeWindow();
        // Keep a hidden top-level window as the clipboard owner during restoration.
        window.CreateHandle(new CreateParams());
        try
        {
            if (!Open(window.Handle, "backup")) return false;
            try
            {
                uint format = 0;
                while (true)
                {
                    SetLastError(0);
                    format = EnumClipboardFormats(format);
                    if (format == 0)
                    {
                        if (Marshal.GetLastWin32Error() != 0) throw new InvalidOperationException("Could not enumerate clipboard formats.");
                        break;
                    }
                    // Owner-drawn, legacy metafile and private handles cannot be safely restored here.
                    if (format == 3 || format == 0x80 || format == 0x83 || (format >= 0x200 && format <= 0x3ff))
                        throw new InvalidOperationException("Unsupported clipboard format " + format + ".");
                    IntPtr source = GetClipboardData(format);
                    uint storageFormat = format == 0x82 ? 2 : format;
                    IntPtr copy = source == IntPtr.Zero ? IntPtr.Zero : format == 14 || format == 0x8e
                        ? CopyEnhMetaFile(source, null) : OleDuplicateData(source, (ushort)storageFormat, 0);
                    if (copy == IntPtr.Zero || copy == source)
                        throw new InvalidOperationException("Could not back up clipboard format " + format + ".");
                    copies.Add(new KeyValuePair<uint, IntPtr>(format, copy));
                }
            }
            finally { CloseClipboard(); }

            Console.WriteLine("READY");
            Console.ReadLine();

            Open(window.Handle, "restore");
            try
            {
                // Check ownership by content while holding the lock so a later copy is preserved.
                IntPtr handle = GetClipboardData(13); // CF_UNICODETEXT
                if (handle == IntPtr.Zero) return true;
                IntPtr text = GlobalLock(handle);
                if (text == IntPtr.Zero) throw new InvalidOperationException("Could not read test clipboard text.");
                bool isTestCopy;
                try { isTestCopy = Marshal.PtrToStringUni(text).Replace("\r\n", "\n") == expectedText.Replace("\r\n", "\n"); }
                finally { GlobalUnlock(handle); }
                if (!isTestCopy) return true;
                if (!EmptyClipboard()) throw new InvalidOperationException("Could not restore the Windows clipboard.");
                foreach (var copy in copies)
                {
                    if (SetClipboardData(copy.Key, copy.Value) == IntPtr.Zero)
                        throw new InvalidOperationException("Could not restore clipboard format " + copy.Key + ".");
                    restored++; // The system owns this handle now.
                }
            }
            finally { CloseClipboard(); }
        }
        finally
        {
            for (int index = restored; index < copies.Count; index++)
            {
                var copy = copies[index];
                if (copy.Key == 2 || copy.Key == 9 || copy.Key == 0x82) DeleteObject(copy.Value);
                else if (copy.Key == 14 || copy.Key == 0x8e) DeleteEnhMetaFile(copy.Value);
                else GlobalFree(copy.Value);
            }
            window.DestroyHandle();
        }
        return true;
    }
}
'@
try {
    if ($PSCmdlet.ParameterSetName -eq 'Base64') {
        $ExpectedText = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ExpectedTextBase64))
    }
    Add-Type -ReferencedAssemblies System.Windows.Forms.dll -TypeDefinition $source
    # Exit 3 is only emitted when access was denied before any clipboard write.
    if (-not [WindowsClipboardBackup]::Run($ExpectedText)) { exit 3 }
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
