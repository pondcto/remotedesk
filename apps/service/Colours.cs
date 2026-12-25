using System.Runtime.CompilerServices;
using System.Runtime.Intrinsics;

namespace RemoteMorrow.Service;

/// <summary>
/// Turns Windows' BGRA pixels into I420, which is what video encoders work on: brightness for every pixel, colour for every four.
/// Doing it here means less than half the data on the way to the encoder, and none of the work there. (BT.601, limited range.)
/// </summary>
internal static unsafe class Colours
{
    /// <summary>Converts a range of rows. All sizes and positions are even. The planes are those of the range alone, one after the other.</summary>
    public static void Convert(byte* pixels, int stride, int width, int rows, byte* target)
    {
        var u = target + width * rows;
        var v = u + width * rows / 4;
        void Pair(int row)
        {
            uint* a = (uint*)(pixels + (long)row * 2 * stride), b = (uint*)(pixels + ((long)row * 2 + 1) * stride);
            Brightness(a, target + (long)row * 2 * width, width);
            Brightness(b, target + ((long)row * 2 + 1) * width, width);
            Colour(a, b, u + (long)row * width / 2, v + (long)row * width / 2, width);
        }
        // Splitting up a few rows would take longer than converting them.
        if ((long)width * rows < 500_000) for (var row = 0; row < rows / 2; row++) Pair(row);
        else
        {
            const int parts = 4;
            Parallel.For(0, parts, new ParallelOptions { MaxDegreeOfParallelism = parts }, part =>
            {
                for (var row = rows / 2 * part / parts; row < rows / 2 * (part + 1) / parts; row++) Pair(row);
            });
        }
    }

    /// <summary>Puts one converted rectangle into the planes of a larger range.</summary>
    public static void Stamp(byte* pixels, int stride, int width, int rows, byte* target, int targetWidth, int targetRows, int x, int y)
    {
        var u = target + targetWidth * targetRows;
        var v = u + targetWidth * targetRows / 4;
        for (var row = 0; row < rows; row += 2)
        {
            uint* a = (uint*)(pixels + row * stride), b = (uint*)(pixels + (row + 1) * stride);
            Brightness(a, target + (y + row) * targetWidth + x, width);
            Brightness(b, target + (y + row + 1) * targetWidth + x, width);
            var at = (y + row) / 2 * (targetWidth / 2) + x / 2;
            Colour(a, b, u + at, v + at, width);
        }
    }

    [MethodImpl(MethodImplOptions.AggressiveOptimization)]
    private static void Brightness(uint* from, byte* to, int width)
    {
        var i = 0;
        for (; Vector256.IsHardwareAccelerated && i + 32 <= width; i += 32)
        {
            var low = Vector256.Narrow(Brightness(Vector256.Load(from + i)), Brightness(Vector256.Load(from + i + 8)));
            var high = Vector256.Narrow(Brightness(Vector256.Load(from + i + 16)), Brightness(Vector256.Load(from + i + 24)));
            Vector256.Narrow(low, high).Store(to + i);
        }
        for (; i < width; i++) to[i] = (byte)(((from[i] & 0xFF) * 25 + (from[i] >> 8 & 0xFF) * 129 + (from[i] >> 16 & 0xFF) * 66 + 4224) >> 8);
    }
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static Vector256<uint> Brightness(Vector256<uint> p)
    {
        var mask = Vector256.Create(0xFFu);
        return ((p & mask) * 25u + ((p >>> 8) & mask) * 129u + ((p >>> 16) & mask) * 66u + Vector256.Create(4224u)) >>> 8;
    }

    [MethodImpl(MethodImplOptions.AggressiveOptimization)]
    private static void Colour(uint* a, uint* b, byte* u, byte* v, int width)
    {
        var i = 0;
        for (; Vector256.IsHardwareAccelerated && i + 32 <= width; i += 32)
        {
            var (u0, v0) = Colour(Vector256.Load(a + i), Vector256.Load(b + i));
            var (u1, v1) = Colour(Vector256.Load(a + i + 8), Vector256.Load(b + i + 8));
            var (u2, v2) = Colour(Vector256.Load(a + i + 16), Vector256.Load(b + i + 16));
            var (u3, v3) = Colour(Vector256.Load(a + i + 24), Vector256.Load(b + i + 24));
            Pack(u0, u1, u2, u3).Store(u + i / 2);
            Pack(v0, v1, v2, v3).Store(v + i / 2);
        }
        for (; i < width; i += 2)
        {
            int blue = 0, green = 0, red = 0;
            foreach (var p in stackalloc[] { a[i], a[i + 1], b[i], b[i + 1] })
            {
                blue += (int)(p & 0xFF);
                green += (int)(p >> 8 & 0xFF);
                red += (int)(p >> 16 & 0xFF);
            }
            u[i / 2] = (byte)((112 * blue - 74 * green - 38 * red + 131584) >> 10);
            v[i / 2] = (byte)((112 * red - 94 * green - 18 * blue + 131584) >> 10);
        }
    }
    /// <summary>Eight pixels of two rows become four values, each in the low byte of 64 bits.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static (Vector256<ulong> U, Vector256<ulong> V) Colour(Vector256<uint> a, Vector256<uint> b)
    {
        var both = Vector256.Create(0x00FF00FFu);
        var redBlue = ((a & both) + (b & both)).AsUInt64();
        var greens = (((a >>> 8) & Vector256.Create(0xFFu)) + ((b >>> 8) & Vector256.Create(0xFFu))).AsUInt64();
        var word = Vector256.Create(0xFFFFFFFFul);
        var rb = ((redBlue & word) + (redBlue >>> 32)).AsInt32();
        var green = ((greens & word) + (greens >>> 32)).AsInt32();
        var blue = rb & Vector256.Create(0xFFFF);
        var red = rb >>> 16;
        var middle = Vector256.Create(131584); // 128, and a half for rounding, in units of 1/1024.
        var low = Vector256.Create(0xFFul);
        return (((blue * 112 - green * 74 - red * 38 + middle) >> 10).AsUInt64() & low, ((red * 112 - green * 94 - blue * 18 + middle) >> 10).AsUInt64() & low);
    }
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static Vector128<byte> Pack(Vector256<ulong> a, Vector256<ulong> b, Vector256<ulong> c, Vector256<ulong> d)
    {
        var words = Vector256.Narrow(Vector256.Narrow(a, b), Vector256.Narrow(c, d));
        return Vector256.Narrow(words, words).GetLower();
    }
}
