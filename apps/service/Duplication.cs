using System.Runtime.InteropServices;

namespace RemoteMorrow.Service;

/// <summary>
/// One monitor's picture through DXGI desktop duplication. Windows wakes the caller the moment it has drawn something and says
/// which rows changed, where every other way means asking again and again. The pointer isn't part of the picture.
///
/// Only the few calls needed are made, by their place in each interface's table, so no COM library has to be shipped.
/// </summary>
internal sealed unsafe class Duplication : IDisposable
{
    public enum Outcome { Changed, Still, Lost }

    private const int WaitTimeout = unchecked((int)0x887A0027);
    private const uint Bgra = 87, Staging = 3, CpuRead = 0x20000, Read = 1, SdkVersion = 7;

    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct OutputDescription { public fixed char Name[32]; public Rect Area; public int Attached, Rotation; public nint Monitor; }

    [StructLayout(LayoutKind.Sequential)]
    private struct FrameInfo { public long Presented, PointerMoved; public uint Accumulated; public int Coalesced, Masked, PointerX, PointerY, PointerVisible; public uint MetadataSize, PointerShapeSize; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MoveRect { public int FromX, FromY; public Rect To; }

    [StructLayout(LayoutKind.Sequential)]
    private struct TextureDescription { public uint Width, Height, MipLevels, ArraySize, Format, Samples, Quality, Usage, Bind, Cpu, Misc; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Mapped { public byte* Data; public uint RowPitch, DepthPitch; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Box { public uint Left, Top, Front, Right, Bottom, Back; }

    private readonly int width, height;
    private nint device, context, duplication, copy;
    private byte[] metadata = new byte[4096];
    private bool first = true;

    private Duplication(int width, int height) => (this.width, this.height) = (width, height);

    /// <summary>Null when Windows won't duplicate this monitor: it is off, turned on its side, or already duplicated by too many programs.</summary>
    public static Duplication? Open(int x, int y, int width, int height)
    {
        nint factory = 0;
        if (Native.CreateDXGIFactory1(new Guid("770aae78-f26f-4dba-a829-253c83d1b387"), out factory) < 0) return null;
        try
        {
            for (uint a = 0; ; a++)
            {
                nint adapter;
                if (((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)Table(factory)[12])(factory, a, &adapter) < 0) return null;
                try
                {
                    for (uint o = 0; ; o++)
                    {
                        nint output;
                        if (((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)Table(adapter)[7])(adapter, o, &output) < 0) break;
                        try
                        {
                            OutputDescription d;
                            if (((delegate* unmanaged[Stdcall]<nint, OutputDescription*, int>)Table(output)[7])(output, &d) < 0) continue;
                            if (d.Attached == 0 || d.Rotation > 1 || d.Area.Left != x || d.Area.Top != y || d.Area.Right - d.Area.Left != width || d.Area.Bottom - d.Area.Top != height) continue;
                            var made = new Duplication(width, height);
                            if (made.Start(adapter, output)) return made;
                            made.Dispose();
                            return null;
                        }
                        finally { Release(ref output); }
                    }
                }
                finally { Release(ref adapter); }
            }
        }
        finally { Release(ref factory); }
    }

    private bool Start(nint adapter, nint output)
    {
        if (Native.D3D11CreateDevice(adapter, 0, 0, 0, 0, 0, SdkVersion, out device, 0, out context) < 0) return false;
        var wanted = new Guid("00cddea8-939b-4b83-a340-a685226666cc"); // IDXGIOutput1
        nint output1;
        if (((delegate* unmanaged[Stdcall]<nint, Guid*, nint*, int>)Table(output)[0])(output, &wanted, &output1) < 0) return false;
        nint made = 0;
        var result = ((delegate* unmanaged[Stdcall]<nint, nint, nint*, int>)Table(output1)[22])(output1, device, &made);
        Release(ref output1);
        if (result < 0) return false;
        duplication = made;
        var description = new TextureDescription { Width = (uint)width, Height = (uint)height, MipLevels = 1, ArraySize = 1, Format = Bgra, Samples = 1, Usage = Staging, Cpu = CpuRead };
        nint texture;
        if (((delegate* unmanaged[Stdcall]<nint, TextureDescription*, nint, nint*, int>)Table(device)[5])(device, &description, 0, &texture) < 0) return false;
        copy = texture;
        return true;
    }

    /// <summary>Waits until something is drawn or the time is up, and adds the rows that changed.</summary>
    public Outcome Next(uint milliseconds, Bands changed)
    {
        FrameInfo info;
        nint resource;
        var result = ((delegate* unmanaged[Stdcall]<nint, uint, FrameInfo*, nint*, int>)Table(duplication)[8])(duplication, milliseconds, &info, &resource);
        if (result == WaitTimeout) return Outcome.Still;
        if (result < 0) return Outcome.Lost;
        try
        {
            if (info.Presented == 0 && !first) return Outcome.Still; // Only the pointer moved.
            var before = changed.Count;
            if (first || !ReadChanges(info.MetadataSize, changed)) changed.Add(0, height);
            else if (changed.Count == before) return Outcome.Still;
            var wanted = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c"); // ID3D11Texture2D
            nint texture;
            if (((delegate* unmanaged[Stdcall]<nint, Guid*, nint*, int>)Table(resource)[0])(resource, &wanted, &texture) < 0) return Outcome.Lost;
            changed.Merge(height);
            foreach (var (top, bottom) in changed)
            {
                var box = new Box { Top = (uint)top, Right = (uint)width, Bottom = (uint)bottom, Back = 1 };
                ((delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, uint, nint, uint, Box*, void>)Table(context)[46])(context, copy, 0, 0, (uint)top, 0, texture, 0, &box);
            }
            Release(ref texture);
            first = false;
            return Outcome.Changed;
        }
        finally
        {
            Release(ref resource);
            ((delegate* unmanaged[Stdcall]<nint, int>)Table(duplication)[14])(duplication);
        }
    }

    /// <summary>False when Windows doesn't say what changed.</summary>
    private bool ReadChanges(uint size, Bands changed)
    {
        if (size == 0) return false;
        if (metadata.Length < size) metadata = new byte[size];
        fixed (byte* buffer = metadata)
        {
            uint used;
            if (((delegate* unmanaged[Stdcall]<nint, uint, void*, uint*, int>)Table(duplication)[10])(duplication, (uint)metadata.Length, buffer, &used) < 0) return false;
            foreach (ref var m in new Span<MoveRect>(buffer, (int)used / sizeof(MoveRect))) changed.Add(m.To.Top, m.To.Bottom);
            if (((delegate* unmanaged[Stdcall]<nint, uint, void*, uint*, int>)Table(duplication)[9])(duplication, (uint)metadata.Length, buffer, &used) < 0) return false;
            foreach (ref var r in new Span<Rect>(buffer, (int)used / sizeof(Rect))) changed.Add(r.Top, r.Bottom);
        }
        return true;
    }

    /// <summary>The whole picture as it is now, until <see cref="Unlock"/>.</summary>
    public bool Lock(out byte* pixels, out int stride)
    {
        Mapped mapped;
        var ok = ((delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, Mapped*, int>)Table(context)[14])(context, copy, 0, Read, 0, &mapped) >= 0;
        pixels = ok ? mapped.Data : null;
        stride = ok ? (int)mapped.RowPitch : 0;
        return ok;
    }
    public void Unlock() => ((delegate* unmanaged[Stdcall]<nint, nint, uint, void>)Table(context)[15])(context, copy, 0);

    private static void** Table(nint instance) => *(void***)instance;
    private static void Release(ref nint instance)
    {
        if (instance != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Table(instance)[2])(instance);
        instance = 0;
    }
    public void Dispose()
    {
        Release(ref copy);
        Release(ref duplication);
        Release(ref context);
        Release(ref device);
    }
}

/// <summary>Ranges of rows. Merged, they are in order, don't touch, and start and end on even rows, as colour is stored for two rows at a time.</summary>
internal sealed class Bands
{
    /// <summary>Sending this many unchanged rows costs less than another message.</summary>
    private const int Gap = 32;
    private readonly List<(int Top, int Bottom)> bands = [];

    public int Count => bands.Count;
    public void Clear() => bands.Clear();
    public void Add(int top, int bottom)
    {
        if (bottom > top) bands.Add((top, bottom));
    }
    public void Merge(int height)
    {
        bands.Sort();
        var kept = 0;
        foreach (var (top, bottom) in bands.ToArray())
        {
            var (from, to) = (Math.Max(0, top) & ~1, Math.Min(height, bottom + 1) & ~1);
            if (to <= from) continue;
            if (kept > 0 && from - bands[kept - 1].Bottom < Gap) bands[kept - 1] = (bands[kept - 1].Top, Math.Max(bands[kept - 1].Bottom, to));
            else bands[kept++] = (from, to);
        }
        bands.RemoveRange(kept, bands.Count - kept);
    }
    public List<(int Top, int Bottom)>.Enumerator GetEnumerator() => bands.GetEnumerator();
}
