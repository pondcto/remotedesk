using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;

namespace RemoteMorrow.Service;

/// <summary>
/// Sends pictures of what the host app's own capture can't be relied on to see: the protected screens, and the desktop
/// while no monitor is on. Only rows that changed are sent.
///
/// Arguments: x y width height, in physical pixels, and pictures per second. Output, repeated: width, height, first row, number of rows
/// (32 bits each), then those rows as RGBA. Ends when its input closes.
/// </summary>
internal static unsafe class ScreenCapture
{
    public static int Run(string[] args)
    {
        var n = args.Select(a => int.Parse(a, CultureInfo.InvariantCulture)).ToArray();
        var (x, y, width, height) = (n[0], n[1], n[2], n[3]);
        var interval = TimeSpan.FromSeconds(1.0 / Math.Clamp(n[4], 1, 60));
        if (width is < 1 or > 16384 || height is < 1 or > 16384) throw new ArgumentException("Unreasonable screen size.");
        new Thread(() =>
        {
            Console.OpenStandardInput().CopyTo(Stream.Null);
            Environment.Exit(0);
        }) { IsBackground = true }.Start();

        using var output = Console.OpenStandardOutput();
        var memory = Native.CreateCompatibleDC(0);
        var format = new Native.BitmapInfo { Size = 40, Width = width, Height = -height, Planes = 1, BitCount = 32 }; // Negative: top row first.
        var bitmap = Native.CreateDIBSection(memory, ref format, 0, out var bits, 0, 0);
        Native.Check(bitmap != 0, "Preparing the picture");
        Native.SelectObject(memory, bitmap);
        var picture = new ReadOnlySpan<uint>((void*)bits, width * height);
        var sent = new uint[width * height];
        var message = new uint[4 + width * height];
        var first = true;

        while (true)
        {
            var started = Stopwatch.GetTimestamp();
            Desktops.Follow();
            if (Grab(memory, x, y, width, height))
            {
                Native.GdiFlush();
                int top = 0, bottom = height;
                if (!first)
                {
                    while (top < bottom && picture.Slice(top * width, width).SequenceEqual(sent.AsSpan(top * width, width))) top++;
                    while (bottom > top && picture.Slice((bottom - 1) * width, width).SequenceEqual(sent.AsSpan((bottom - 1) * width, width))) bottom--;
                }
                if (bottom > top)
                {
                    var changed = picture.Slice(top * width, (bottom - top) * width);
                    changed.CopyTo(sent.AsSpan(top * width));
                    (message[0], message[1], message[2], message[3]) = ((uint)width, (uint)height, (uint)top, (uint)(bottom - top));
                    // Windows stores BGR, the web expects RGB.
                    for (var i = 0; i < changed.Length; i++)
                    {
                        var p = changed[i];
                        message[4 + i] = 0xFF000000 | (p & 0xFF) << 16 | p & 0xFF00 | p >> 16 & 0xFF;
                    }
                    output.Write(MemoryMarshal.AsBytes(message.AsSpan(0, 4 + changed.Length)));
                    output.Flush();
                    first = false;
                }
            }
            var rest = interval - Stopwatch.GetElapsedTime(started);
            if (rest > TimeSpan.Zero) Thread.Sleep(rest);
        }
    }

    private static bool Grab(nint memory, int x, int y, int width, int height)
    {
        // Asked for anew each time, as it belongs to whichever desktop this thread is on.
        var screen = Native.GetDC(0);
        if (screen == 0) return false;
        try
        {
            if (!Native.BitBlt(memory, 0, 0, width, height, screen, x, y, 0x40CC0020 /* SRCCOPY | CAPTUREBLT */)) return false;
        }
        finally
        {
            Native.ReleaseDC(0, screen);
        }
        DrawPointer(memory, x, y);
        return true;
    }

    private static void DrawPointer(nint memory, int x, int y)
    {
        var pointer = new Native.CursorInfo { Size = sizeof(Native.CursorInfo) };
        if (!Native.GetCursorInfo(ref pointer) || pointer.Flags != 1 || !Native.GetIconInfo(pointer.Cursor, out var icon)) return;
        Native.DrawIconEx(memory, pointer.X - x - (int)icon.HotspotX, pointer.Y - y - (int)icon.HotspotY, pointer.Cursor, 0, 0, 0, 0, 3);
        if (icon.Mask != 0) Native.DeleteObject(icon.Mask);
        if (icon.Color != 0) Native.DeleteObject(icon.Color);
    }
}
