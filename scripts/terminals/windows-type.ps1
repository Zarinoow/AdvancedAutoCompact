# Type text into the console of a process (conhost or Windows Terminal), then press Enter.
# It writes key events into that console's input buffer: no window focus is needed.
# Usage: powershell -File windows-type.ps1 -TargetPid <pid> -Text <text>
param(
  [Parameter(Mandatory = $true)][uint32]$TargetPid,
  [Parameter(Mandatory = $true)][string]$Text
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ConsoleTyper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct KEY_EVENT_RECORD {
    public int bKeyDown;
    public ushort wRepeatCount;
    public ushort wVirtualKeyCode;
    public ushort wVirtualScanCode;
    public char UnicodeChar;
    public uint dwControlKeyState;
  }

  [StructLayout(LayoutKind.Explicit, CharSet = CharSet.Unicode)]
  public struct INPUT_RECORD {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public KEY_EVENT_RECORD KeyEvent;
  }

  [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint processId);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool WriteConsoleInputW(IntPtr input, INPUT_RECORD[] records, uint length, out uint written);

  const ushort KEY_EVENT = 1;
  const ushort VK_RETURN = 0x0D;

  static INPUT_RECORD Key(char c, ushort virtualKey, bool down) {
    INPUT_RECORD record = new INPUT_RECORD();
    record.EventType = KEY_EVENT;
    record.KeyEvent.bKeyDown = down ? 1 : 0;
    record.KeyEvent.wRepeatCount = 1;
    record.KeyEvent.wVirtualKeyCode = virtualKey;
    record.KeyEvent.UnicodeChar = c;
    return record;
  }

  public static void Type(uint processId, string text) {
    string keys = text + "\r";
    INPUT_RECORD[] records = new INPUT_RECORD[keys.Length * 2];
    for (int i = 0; i < keys.Length; i++) {
      ushort virtualKey = keys[i] == '\r' ? VK_RETURN : (ushort)0;
      records[2 * i] = Key(keys[i], virtualKey, true);
      records[2 * i + 1] = Key(keys[i], virtualKey, false);
    }

    FreeConsole();
    if (!AttachConsole(processId)) throw new Exception("AttachConsole failed: " + Marshal.GetLastWin32Error());
    try {
      // GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, OPEN_EXISTING
      IntPtr input = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
      if (input == new IntPtr(-1)) throw new Exception("Cannot open CONIN$: " + Marshal.GetLastWin32Error());
      try {
        uint written;
        if (!WriteConsoleInputW(input, records, (uint)records.Length, out written)) {
          throw new Exception("WriteConsoleInput failed: " + Marshal.GetLastWin32Error());
        }
      } finally {
        CloseHandle(input);
      }
    } finally {
      FreeConsole();
    }
  }
}
"@

[ConsoleTyper]::Type($TargetPid, $Text)
