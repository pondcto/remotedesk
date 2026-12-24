using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

namespace RemoteMorrow.Service;

/// <summary>A started process, tied to a job so that it can't outlive whoever started it.</summary>
internal sealed class Launched(nint process, nint job, uint id) : IDisposable
{
    public uint Id => id;

    public bool Wait(TimeSpan time) => Native.WaitForSingleObject(process, (uint)Math.Min(time.TotalMilliseconds, uint.MaxValue - 1)) == 0;

    public int ExitCode => Native.GetExitCodeProcess(process, out var code) ? unchecked((int)code) : -1;

    public void Dispose()
    {
        Native.CloseHandle(job);
        Native.CloseHandle(process);
    }
}

internal static unsafe class Launcher
{
    public static bool IsSystem { get; } = WindowsIdentity.GetCurrent().IsSystem;

    /// <summary>This process's own rights, moved into another session when a service has to appear there.</summary>
    public static nint OwnToken(uint? session)
    {
        Native.Check(Native.OpenProcessToken(Process.GetCurrentProcess().Handle, Native.MaximumAllowed, out var own), "Opening own token");
        try
        {
            Native.Check(Native.DuplicateTokenEx(own, Native.MaximumAllowed, 0, Native.SecurityImpersonation, Native.TokenPrimary, out var copy), "Copying own token");
            if (session is uint id) Native.Check(Native.SetTokenInformation(copy, Native.TokenSessionId, ref id, sizeof(uint)), "Moving token to the session");
            return copy;
        }
        finally
        {
            Native.CloseHandle(own);
        }
    }

    public static Launched Start(nint token, string exe, IEnumerable<string> args, IReadOnlyDictionary<string, string> extraEnvironment, nint[]? stdio, uint jobLimits, uint flags)
    {
        var commandLine = CommandLine.Join([exe, .. args]);
        var environment = Environment(token, extraEnvironment);
        // Only these three handles cross over, never something else that happens to be inheritable.
        var handles = stdio ?? [];
        foreach (var handle in handles) Native.Check(Native.SetHandleInformation(handle, 1, 1), "Sharing a handle");

        nuint size = 0;
        Native.InitializeProcThreadAttributeList(0, 1, 0, ref size);
        var attributes = Marshal.AllocHGlobal((nint)size);
        var initialized = false;
        try
        {
            Native.Check(Native.InitializeProcThreadAttributeList(attributes, 1, 0, ref size), "Preparing process attributes");
            initialized = true;
            fixed (nint* list = handles)
            fixed (char* environmentBlock = environment)
            fixed (char* line = $"{commandLine}\0")
            fixed (char* desktop = "winsta0\\default\0")
            {
                var startup = new Native.StartupInfoEx { Info = { Size = sizeof(Native.StartupInfoEx), Desktop = IsSystem ? desktop : null }, Attributes = attributes };
                if (handles.Length > 0)
                {
                    Native.Check(Native.UpdateProcThreadAttribute(attributes, 0, Native.AttributeHandleList, list, (nuint)(handles.Length * sizeof(nint)), 0, 0), "Listing shared handles");
                    startup.Info.Flags = Native.UseStdHandles;
                    (startup.Info.StdInput, startup.Info.StdOutput, startup.Info.StdError) = (handles[0], handles[1], handles[2]);
                }
                Native.Check(Native.CreateProcessAsUserW(token, exe, line, 0, 0, handles.Length > 0,
                    Native.CreateSuspended | Native.CreateUnicodeEnvironment | Native.ExtendedStartupInfo | flags, environmentBlock, null, &startup, out var info), $"Starting {exe}");
                // Suspended until it's in the job, so it can't start anything that escapes.
                var job = Native.CreateJobObjectW(0, 0);
                var limits = new Native.JobLimits { LimitFlags = jobLimits };
                var tied = job != 0 && Native.SetInformationJobObject(job, Native.JobExtendedLimits, ref limits, sizeof(Native.JobLimits)) && Native.AssignProcessToJobObject(job, info.Process);
                if (!tied)
                {
                    var error = Marshal.GetLastPInvokeErrorMessage();
                    Native.TerminateProcess(info.Process, 1);
                    throw new InvalidOperationException($"Couldn't supervise {exe}: {error}");
                }
                Native.ResumeThread(info.Thread);
                Native.CloseHandle(info.Thread);
                return new Launched(info.Process, job, info.ProcessId);
            }
        }
        finally
        {
            if (initialized) Native.DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(attributes);
        }
    }

    /// <summary>The token owner's own variables plus the extra ones, in the form Windows expects.</summary>
    private static string Environment(nint token, IReadOnlyDictionary<string, string> extra)
    {
        Native.Check(Native.CreateEnvironmentBlock(out var block, token, false), "Reading environment variables");
        var variables = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            for (var at = block; *at != 0;)
            {
                var entry = new string(at);
                at += entry.Length + 1;
                var split = entry.IndexOf('=', 1); // Names such as "=C:" start with the separator.
                if (split > 0) variables[entry[..split]] = entry[(split + 1)..];
            }
        }
        finally
        {
            Native.DestroyEnvironmentBlock(block);
        }
        foreach (var (name, value) in extra) variables[name] = value;
        var text = new StringBuilder();
        foreach (var (name, value) in variables) text.Append(name).Append('=').Append(value).Append('\0');
        return text.Append('\0').ToString();
    }
}

internal static class CommandLine
{
    /// <summary>Quotes arguments so that the usual Windows parser gives back exactly the same ones.</summary>
    public static string Join(IEnumerable<string> args) => string.Join(' ', args.Select(Quote));

    private static string Quote(string arg)
    {
        if (arg.Length > 0 && !arg.Any(c => char.IsWhiteSpace(c) || c == '"')) return arg;
        var text = new StringBuilder("\"");
        var slashes = 0;
        foreach (var c in arg)
        {
            if (c == '\\') { slashes++; continue; }
            // Backslashes only need doubling in front of a quote.
            text.Append('\\', c == '"' ? slashes * 2 + 1 : slashes).Append(c);
            slashes = 0;
        }
        return text.Append('\\', slashes * 2).Append('"').ToString();
    }
}
