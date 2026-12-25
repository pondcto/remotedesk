using System.Globalization;
using System.Text;

namespace RemoteMorrow.Service;

/// <summary>The mouse pointer: where it is and what it looks like, and drawing it where the viewer can't do that itself.</summary>
internal sealed unsafe class Pointer
{
    /// <summary>Windows' own pointers have the same handle in every program, and browsers have each of them too.</summary>
    private static readonly Dictionary<nint, string> known = new (int Id, string Name)[]
    {
        (32512, "default"), (32513, "text"), (32514, "wait"), (32515, "crosshair"), (32642, "nwse-resize"), (32643, "nesw-resize"), (32644, "ew-resize"),
        (32645, "ns-resize"), (32646, "move"), (32648, "not-allowed"), (32649, "pointer"), (32650, "progress"), (32651, "help"),
    }.Select(x => (Handle: Native.LoadCursor(0, x.Id), x.Name)).Where(x => x.Handle != 0).DistinctBy(x => x.Handle).ToDictionary(x => x.Handle, x => x.Name);
    /// <summary>What browsers accept.</summary>
    private const int Largest = 128;

    private readonly int left, top, width, height;
    private readonly Bitmap back = new(Largest + 2, Largest + 2);
    private Native.CursorInfo now;
    private (int X, int Y, int Width, int Height, int HotX, int HotY) shape;
    private (nint Cursor, int X, int Y)? told;

    public Pointer(int left, int top, int width, int height) => (this.left, this.top, this.width, this.height) = (left, top, width, height);

    /// <summary>The part of the picture it covers. Even everywhere, and empty when it can't be seen.</summary>
    public (int Left, int Top, int Right, int Bottom) Area { get; private set; }

    /// <summary>Looks again. Returns what the viewer should know, or null when nothing changed.</summary>
    public string? Update()
    {
        var info = new Native.CursorInfo { Size = sizeof(Native.CursorInfo) };
        if (!Native.GetCursorInfo(ref info)) return null;
        // There is none while a program hides it, and never on a computer without a mouse. The viewer still needs one to aim with, so
        // the last one stays, or an ordinary arrow. The picture doesn't show it.
        if (info.Cursor == 0) (info.Cursor, info.Flags) = (now.Cursor, 0);
        var changed = info.Cursor != now.Cursor;
        now = info;
        if (changed) shape = Measure(info.Cursor);
        var (x, y) = (info.X - left - shape.HotX, info.Y - top - shape.HotY);
        var (l, t, r, b) = (Math.Max(0, x) & ~1, Math.Max(0, y) & ~1, Math.Min(width, x + shape.Width + 1) & ~1, Math.Min(height, y + shape.Height + 1) & ~1);
        Area = info.Flags == 1 && r > l && b > t ? (l, t, r, b) : default;
        if (told == (info.Cursor, info.X, info.Y)) return null;
        var text = new StringBuilder(string.Create(CultureInfo.InvariantCulture, $"{{\"x\":{info.X - left},\"y\":{info.Y - top}"));
        if (told?.Cursor != info.Cursor)
        {
            var name = known.GetValueOrDefault(info.Cursor);
            if (name is not null || shape.Width == 0) text.Append($",\"css\":\"{name ?? "default"}\"");
            else text.Append(CultureInfo.InvariantCulture, $",\"image\":\"{System.Convert.ToBase64String(Picture(info.Cursor))}\",\"width\":{shape.Width},\"height\":{shape.Height},\"hotX\":{shape.HotX},\"hotY\":{shape.HotY}");
        }
        told = (info.Cursor, info.X, info.Y);
        return text.Append('}').ToString();
    }

    private static (int, int, int, int, int, int) Measure(nint cursor)
    {
        if (!Native.GetIconInfo(cursor, out var icon)) return default;
        Native.BitmapSize size;
        var ok = Native.GetObject(icon.Color != 0 ? icon.Color : icon.Mask, sizeof(Native.BitmapSize), &size) != 0;
        // Without colours, the mask holds two pictures, one above the other.
        var (width, height) = ok ? (size.Width, icon.Color != 0 ? size.Height : size.Height / 2) : (0, 0);
        if (icon.Mask != 0) Native.DeleteObject(icon.Mask);
        if (icon.Color != 0) Native.DeleteObject(icon.Color);
        return width is < 1 or > Largest || height is < 1 or > Largest ? default : (0, 0, width, height, (int)icon.HotspotX, (int)icon.HotspotY);
    }

    /// <summary>As RGBA. Windows doesn't say how transparent each point is, but drawing it on black and on white shows it.</summary>
    private byte[] Picture(nint cursor)
    {
        var (w, h) = (shape.Width, shape.Height);
        using Bitmap black = new(w, h), white = new(w, h);
        new Span<uint>((void*)black.Bits, w * h).Clear();
        new Span<uint>((void*)white.Bits, w * h).Fill(0xFFFFFF);
        foreach (var on in new[] { black, white }) Native.DrawIconEx(on.Context, 0, 0, cursor, 0, 0, 0, 0, 3);
        Native.GdiFlush();
        var picture = new byte[w * h * 4];
        for (var i = 0; i < w * h; i++)
        {
            var (b, l) = (((uint*)black.Bits)[i], ((uint*)white.Bits)[i]);
            var alpha = Math.Clamp(255 - ((int)(l >> 8 & 0xFF) - (int)(b >> 8 & 0xFF)), 0, 255);
            for (var c = 0; c < 3 && alpha > 0; c++) picture[i * 4 + c] = (byte)Math.Min(255, (b >> (16 - 8 * c) & 0xFF) * 255 / alpha);
            picture[i * 4 + 3] = (byte)alpha;
        }
        return picture;
    }

    /// <summary>Draws it into a converted range of rows that contains all of it.</summary>
    public void Draw(byte* pixels, int stride, byte* target, int bandTop, int bandRows)
    {
        var (l, t, r, b) = Area;
        var backStride = back.Width * 4;
        for (var row = t; row < b; row++) Buffer.MemoryCopy(pixels + (long)row * stride + l * 4, (byte*)back.Bits + (row - t) * backStride, backStride, (r - l) * 4);
        Native.DrawIconEx(back.Context, now.X - left - shape.HotX - l, now.Y - top - shape.HotY - t, now.Cursor, 0, 0, 0, 0, 3);
        Native.GdiFlush();
        Colours.Stamp((byte*)back.Bits, backStride, r - l, b - t, target, width, bandRows, l, t - bandTop);
    }
}

/// <summary>Memory that Windows can draw into.</summary>
internal sealed unsafe class Bitmap : IDisposable
{
    public readonly nint Context, Bits;
    public readonly int Width;
    private readonly nint bitmap;

    public Bitmap(int width, int height)
    {
        Width = width;
        Context = Native.CreateCompatibleDC(0);
        var format = new Native.BitmapInfo { Size = 40, Width = width, Height = -height, Planes = 1, BitCount = 32 }; // Negative: top row first.
        bitmap = Native.CreateDIBSection(Context, ref format, 0, out Bits, 0, 0);
        Native.Check(bitmap != 0, "Preparing the picture");
        Native.SelectObject(Context, bitmap);
    }
    public void Dispose()
    {
        Native.DeleteDC(Context);
        Native.DeleteObject(bitmap);
    }
}
