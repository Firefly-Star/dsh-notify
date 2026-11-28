// Test-only: dump the window tree of one process so a headless agent can
// verify what the helper actually rendered (labels, buttons, header).
//
//   DumpWindow.exe <pid>
//
// Compiled with the in-box csc; never shipped in the plugin package.

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

internal static class DumpWindow
{
    private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hwnd, int index);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);

    [DllImport("user32.dll")]
    private static extern int GetWindowRgn(IntPtr hwnd, IntPtr region);

    [DllImport("gdi32.dll")]
    private static extern int GetRgnBox(IntPtr region, out RECT box);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr obj);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    private static uint _target;

    public static void Main(string[] args)
    {
        if (args.Length < 1 || !uint.TryParse(args[0], out _target))
        {
            Console.WriteLine("usage: DumpWindow.exe <pid>");
            return;
        }
        EnumWindows(delegate(IntPtr hwnd, IntPtr lparam)
        {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != _target) return true;
            Print(hwnd, 0);
            EnumChildWindows(hwnd, delegate(IntPtr child, IntPtr unused)
            {
                Print(child, 1);
                return true;
            }, IntPtr.Zero);
            return true;
        }, IntPtr.Zero);
    }

    private static void Print(IntPtr hwnd, int depth)
    {
        StringBuilder text = new StringBuilder(512);
        GetWindowText(hwnd, text, text.Capacity);
        StringBuilder cls = new StringBuilder(256);
        GetClassName(hwnd, cls, cls.Capacity);
        RECT rect;
        GetWindowRect(hwnd, out rect);
        int exStyle = GetWindowLong(hwnd, -20);
        IntPtr rgn = CreateRectRgn(0, 0, 0, 0);
        int rgnType = GetWindowRgn(hwnd, rgn);
        RECT box;
        GetRgnBox(rgn, out box);
        DeleteObject(rgn);
        Console.WriteLine("{0}{1} [{2}] visible={3} rect=({4},{5})-({6},{7}) topmost={8} layered={9} rgnType={10} rgnBox=({11},{12})-({13},{14}) text={15}",
            new string(' ', depth * 2),
            hwnd.ToInt64(),
            cls,
            IsWindowVisible(hwnd),
            rect.Left, rect.Top, rect.Right, rect.Bottom,
            (exStyle & 0x00000008) != 0,
            (exStyle & 0x00080000) != 0,
            rgnType, box.Left, box.Top, box.Right, box.Bottom,
            text.ToString().Replace("\r", "\\r").Replace("\n", "\\n"));
    }
}
