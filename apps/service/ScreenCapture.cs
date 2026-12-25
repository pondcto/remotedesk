using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

namespace RemoteMorrow.Service;

/// <summary>
/// Sends pictures of one monitor, whichever desktop it shows, with as little delay as possible: as soon as Windows has drawn
/// something, and only the rows that changed.
///
/// Arguments: x y width height, in physical pixels, and the most pictures per second. Each message starts with five numbers of
/// 32 bits: width, height, first row, number of rows, and 1 if it completes a picture. The rows follow as I420. A width of 0
/// announces text instead, as many bytes as the second number says: JSON about the pointer.
/// Reads one request per line: "pointer 1|0" draws the pointer into the picture or leaves it out. Ends when its input closes.
/// </summary>
internal static unsafe class ScreenCapture
{
    private const int Header = 20;
    private static volatile bool drawPointer = true;

    public static int Run(string[] args)
    {
        var n = args.Select(a => int.Parse(a, CultureInfo.InvariantCulture)).ToArray();
        var (x, y, fullWidth, fullHeight) = (n[0], n[1], n[2], n[3]);
        if (fullWidth is < 2 or > 16384 || fullHeight is < 2 or > 16384) throw new ArgumentException("Unreasonable screen size.");
        // Slightly shorter than asked for, or a screen of exactly that speed would now and then miss its turn.
        var interval = TimeSpan.FromSeconds(0.9 / Math.Clamp(n[4], 1, 60));
        new Thread(() =>
        {
            while (Console.In.ReadLine() is { } line) if (line.StartsWith("pointer ")) drawPointer = line.EndsWith('1');
            Environment.Exit(0);
        }) { IsBackground = true }.Start();
        _ = Native.timeBeginPeriod(1); // Otherwise waiting a moment takes up to 16 ms.

        var (width, height) = (fullWidth & ~1, fullHeight & ~1);
        using var output = Console.OpenStandardOutput();
        var message = new byte[Header + width * height * 3 / 2];
        var pointer = new Pointer(x, y, width, height);
        var changed = new Bands();
        (int Left, int Top, int Right, int Bottom) drawn = default;
        Duplication? duplication = null;
        CopiedScreen? copied = null;
        var tryAgain = 0L;
        // Usual when Windows switches desktops or the screen's size. Copying fills in until it works again.
        void Lost()
        {
            duplication!.Dispose();
            duplication = null;
            tryAgain = Stopwatch.GetTimestamp() + Stopwatch.Frequency / 10;
        }

        while (true)
        {
            var started = Stopwatch.GetTimestamp();
            Desktops.Follow();
            changed.Clear();
            if (duplication is null && started >= tryAgain)
            {
                duplication = Duplication.Open(x, y, fullWidth, fullHeight);
                tryAgain = started + Stopwatch.Frequency;
                if (duplication is not null) (copied, drawn) = (null, default);
            }
            if (duplication is not null)
            {
                // Short enough to notice a pointer that changed over a still picture.
                if (duplication.Next(30, changed) == Duplication.Outcome.Lost)
                {
                    Lost();
                    continue;
                }
            }
            else
            {
                copied ??= new CopiedScreen(x, y, width, height);
                copied.Next(changed);
            }

            if (pointer.Update() is { } news) Tell(output, news);
            var area = drawPointer ? pointer.Area : default;
            if (area != drawn || changed.Count > 0)
            {
                changed.Add(drawn.Top, drawn.Bottom);
                changed.Add(area.Top, area.Bottom);
                changed.Merge(height);
                byte* pixels = null;
                var stride = width * 4;
                if (duplication is null) pixels = copied!.Pixels;
                else if (!duplication.Lock(out pixels, out stride))
                {
                    Lost();
                    continue;
                }
                var left = changed.Count;
                foreach (var (top, bottom) in changed)
                {
                    var rows = bottom - top;
                    var size = Header + width * rows * 3 / 2;
                    fixed (byte* start = message)
                    {
                        var header = (int*)start;
                        (header[0], header[1], header[2], header[3], header[4]) = (width, height, top, rows, --left == 0 ? 1 : 0);
                        Colours.Convert(pixels + (long)top * stride, stride, width, rows, start + Header);
                        if (area.Bottom > area.Top && area.Top >= top && area.Bottom <= bottom) pointer.Draw(pixels, stride, start + Header, top, rows);
                    }
                    output.Write(message, 0, size);
                }
                duplication?.Unlock();
                drawn = area;
            }
            var took = Stopwatch.GetElapsedTime(started);
            // Being woken takes care of the pace, apart from fast screens. Copying has to be told when, and may take half the time at most.
            var rest = duplication is null ? TimeSpan.FromTicks(Math.Max((interval - took).Ticks, took.Ticks)) : changed.Count > 0 ? interval - took : TimeSpan.Zero;
            if (rest > TimeSpan.Zero) Thread.Sleep(rest);
        }
    }

    private static void Tell(Stream output, string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        var header = new int[Header / 4];
        header[1] = bytes.Length;
        output.Write(MemoryMarshal.AsBytes(header.AsSpan()));
        output.Write(bytes);
    }
}

/// <summary>The screen by copying and comparing all of it, over and over. Slower, but works without a monitor.</summary>
internal sealed unsafe class CopiedScreen(int x, int y, int width, int height)
{
    private readonly Bitmap picture = new(width, height);
    private readonly uint[] before = new uint[width * height];
    private bool first = true;

    public byte* Pixels => (byte*)picture.Bits;

    public void Next(Bands changed)
    {
        // Asked for anew each time, as it belongs to whichever desktop this thread is on.
        var screen = Native.GetDC(0);
        if (screen == 0) return;
        var ok = Native.BitBlt(picture.Context, 0, 0, width, height, screen, x, y, 0x40CC0020 /* SRCCOPY | CAPTUREBLT */);
        Native.ReleaseDC(0, screen);
        if (!ok) return;
        Native.GdiFlush();
        for (var row = 0; row < height; row++)
        {
            var now = new ReadOnlySpan<uint>((uint*)picture.Bits + row * width, width);
            var old = before.AsSpan(row * width, width);
            if (!first && now.SequenceEqual(old)) continue;
            now.CopyTo(old);
            changed.Add(row, row + 1);
        }
        first = false;
    }
}
