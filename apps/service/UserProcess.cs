using System.Diagnostics;

namespace RemoteMorrow.Service;

/// <summary>
/// Starts a program with the rights of whoever is signed in, passing this process's input and output straight through.
/// The host app runs with system rights; files and the terminal must not.
/// </summary>
internal static class UserProcess
{
    /// <summary>Tells the host app that the reason is simply that nobody is signed in.</summary>
    private const int NobodySignedIn = 3;

    /// <summary>[--env NAME=VALUE]... -- program [arguments]</summary>
    public static int Run(string[] args)
    {
        var split = Array.IndexOf(args, "--");
        if (split < 0 || split == args.Length - 1) throw new ArgumentException("No program given.");
        var environment = new Dictionary<string, string>();
        for (var i = 0; i + 1 < split && args[i] == "--env"; i += 2)
        {
            var parts = args[i + 1].Split('=', 2);
            environment[parts[0]] = parts[1];
        }

        nint token;
        if (!Launcher.IsSystem) token = Launcher.OwnToken(null); // Already running as that person.
        else if (!Native.WTSQueryUserToken((uint)Process.GetCurrentProcess().SessionId, out token)) return NobodySignedIn;
        try
        {
            nint[] stdio = [Native.GetStdHandle(-10), Native.GetStdHandle(-11), Native.GetStdHandle(-12)];
            // The program ends with us, but whatever the person starts from its terminal keeps running.
            using var process = Launcher.Start(token, args[split + 1], args[(split + 2)..], environment, stdio,
                Native.JobKillOnClose | Native.JobSilentBreakaway, Native.CreateNoWindow | Native.CreateBreakaway);
            // Our copies would keep the pipes open after the program closes them.
            foreach (var handle in stdio) Native.CloseHandle(handle);
            while (!process.Wait(TimeSpan.FromDays(1))) { }
            return process.ExitCode;
        }
        finally
        {
            Native.CloseHandle(token);
        }
    }
}
