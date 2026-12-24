using System.Globalization;
using Microsoft.Win32;

namespace RemoteMorrow.Service;

/// <summary>
/// Types and clicks on whichever desktop Windows is showing: the normal one, an administrator prompt, or the lock and sign-in screen.
/// A thread can only do that if it owns no windows, which rules out doing it inside the host app.
///
/// Reads one request per line. "i" sends input events separated by ";": "m x y data flags" or "k scan flags".
/// "b 1|0" blocks or frees the local keyboard and mouse. "s" sends Ctrl+Alt+Del.
/// Writes "desktop NAME" whenever Windows switches, and "error TEXT".
/// </summary>
internal static unsafe class InputHelper
{
    public static int Run()
    {
        var output = TextWriter.Synchronized(Console.Out);
        using var watch = new Timer(_ => Report(output), null, 0, 200);
        while (Console.In.ReadLine() is { } line)
        {
            try
            {
                Desktops.Follow();
                switch (line[0])
                {
                    case 'i': Send(line.AsSpan(2)); break;
                    case 'b': Native.Check(Native.BlockInput(line[2] == '1'), "Blocking input"); break;
                    case 's': SecureAttention(); break;
                }
            }
            catch (Exception e)
            {
                output.WriteLine($"error {e.Message.ReplaceLineEndings(" ")}");
                output.Flush();
            }
        }
        return 0;
    }

    private static string? reported;
    private static readonly Lock reporting = new();

    private static void Report(TextWriter output)
    {
        lock (reporting)
        {
            var name = Desktops.Showing();
            if (name == reported) return;
            reported = name;
            output.WriteLine($"desktop {name}");
            output.Flush();
        }
    }

    private static void Send(ReadOnlySpan<char> text)
    {
        var inputs = new List<Native.Input>();
        foreach (var range in text.Split(';'))
        {
            var parts = text[range].ToString().Split(' ');
            var n = parts.Skip(1).Select(p => long.Parse(p, CultureInfo.InvariantCulture)).ToArray();
            inputs.Add(parts[0] == "m"
                ? new() { Type = 0, Data = { Mouse = new() { X = (int)n[0], Y = (int)n[1], Data = unchecked((uint)n[2]), Flags = (uint)n[3] } } }
                : new() { Type = 1, Data = { Key = new() { Scan = (ushort)n[0], Flags = (uint)n[1] } } });
        }
        fixed (Native.Input* first = System.Runtime.InteropServices.CollectionsMarshal.AsSpan(inputs)) Native.SendInput((uint)inputs.Count, first, sizeof(Native.Input));
    }

    /// <summary>Windows takes Ctrl+Alt+Del from services only while a policy says so. It is allowed for this one press, then put back.</summary>
    private static void SecureAttention()
    {
        if (!Launcher.IsSystem) throw new InvalidOperationException("Ctrl+Alt+Del needs the RemoteMorrow service.");
        const string value = "SoftwareSASGeneration";
        using var policy = Registry.LocalMachine.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System");
        var before = policy.GetValue(value);
        var allowed = before is 1 or 3;
        if (!allowed) policy.SetValue(value, 1, RegistryValueKind.DWord);
        try
        {
            Native.SendSAS(false);
            Thread.Sleep(300);
        }
        finally
        {
            if (!allowed)
            {
                if (before is null) policy.DeleteValue(value, false);
                else policy.SetValue(value, before);
            }
        }
    }
}
