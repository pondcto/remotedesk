using System.Diagnostics;

namespace RemoteMorrow.Service;

/// <summary>Run by the installer, with administrator rights.</summary>
internal static class Setup
{
    public static int Install()
    {
        Uninstall(purge: false); // Replaces an older version, wherever it was.
        Sc(true, "create", HostService.Name, "binPath=", $"\"{Environment.ProcessPath}\"", "start=", "auto", "DisplayName=", "RemoteMorrow Host");
        Sc(true, "description", HostService.Name, "Keeps this computer reachable through RemoteMorrow, including the Windows sign-in screen.");
        Sc(true, "failure", HostService.Name, "reset=", "86400", "actions=", "restart/2000/restart/10000/restart/60000");
        Sc(true, "start", HostService.Name);
        return 0;
    }

    public static int Uninstall(bool purge)
    {
        if (Sc(false, "query", HostService.Name) == 0)
        {
            Sc(false, "stop", HostService.Name);
            // Its files can't be replaced or removed until it has really ended.
            for (var i = 0; i < 60 && !Output("query", HostService.Name).Contains("STOPPED"); i++) Thread.Sleep(250);
            Sc(true, "delete", HostService.Name);
        }
        if (purge)
        {
            // The pairing and PIN, in the system account's own profile where ordinary users can't look.
            var data = Path.Combine(Environment.SystemDirectory, @"config\systemprofile\AppData\Roaming\RemoteMorrow Host");
            if (Directory.Exists(data)) Directory.Delete(data, recursive: true);
        }
        return 0;
    }

    private static int Sc(bool required, params string[] args)
    {
        using var process = Start(args);
        var output = process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        if (required && process.ExitCode != 0) throw new InvalidOperationException($"sc {args[0]} failed: {output.Trim()}");
        return process.ExitCode;
    }

    private static string Output(params string[] args)
    {
        using var process = Start(args);
        return process.StandardOutput.ReadToEnd();
    }

    private static Process Start(string[] args)
    {
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe")) { RedirectStandardOutput = true, UseShellExecute = false, CreateNoWindow = true };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        return Process.Start(start)!;
    }
}
