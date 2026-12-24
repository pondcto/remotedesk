using System.Diagnostics;
using System.IO.Pipes;
using System.Text;

namespace RemoteMorrow.Service;

/// <summary>Keeps one host app running where the person at the computer is: in the session shown on its own screen.</summary>
internal sealed class Supervisor(string hostApp, string[] arguments, Action<string> log)
{
    private static readonly TimeSpan Settled = TimeSpan.FromMinutes(5), QuitTime = TimeSpan.FromSeconds(6), LongestPause = TimeSpan.FromMinutes(1);
    private readonly SemaphoreSlim changed = new(0);

    /// <summary>Someone signed in or out, or switched accounts. Looking again now beats waiting for the next check.</summary>
    public void SessionChanged() => changed.Release();

    private static uint CurrentSession() => Launcher.IsSystem ? Native.WTSGetActiveConsoleSessionId() : (uint)Process.GetCurrentProcess().SessionId;

    public async Task Run(CancellationToken stop)
    {
        var pause = TimeSpan.FromSeconds(1);
        while (!stop.IsCancellationRequested)
        {
            // Between one session ending and the next beginning there is no screen to be on.
            var session = CurrentSession();
            if (session == Native.NoSession)
            {
                await Pause(TimeSpan.FromSeconds(1), stop);
                continue;
            }
            var started = Stopwatch.GetTimestamp();
            try
            {
                if (await Watch(session, stop)) continue;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                log($"The host app couldn't be started: {e.Message}");
            }
            if (Stopwatch.GetElapsedTime(started) > Settled) pause = TimeSpan.FromSeconds(1);
            await Pause(pause, stop);
            pause = TimeSpan.FromTicks(Math.Min(pause.Ticks * 2, LongestPause.Ticks));
        }
    }

    /// <summary>Runs the host app until it ends (false), or has to move or stop (true).</summary>
    private async Task<bool> Watch(uint session, CancellationToken stop)
    {
        // A name nobody can guess and only this account can open: a request to quit must come from here.
        var name = $"RemoteMorrow.{Guid.NewGuid():N}";
        await using var control = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly | PipeOptions.FirstPipeInstance);
        using var give = new CancellationTokenSource();
        var connected = control.WaitForConnectionAsync(give.Token);

        var token = Launcher.OwnToken(Launcher.IsSystem ? session : null);
        Launched host;
        try
        {
            host = Launcher.Start(token, hostApp, [.. arguments, $"--service={name}"], new Dictionary<string, string>(), null, Native.JobKillOnClose | Native.JobBreakawayAllowed, 0);
        }
        finally
        {
            Native.CloseHandle(token);
        }
        using (host)
        {
            log($"Host app started in session {session} (process {host.Id}).");
            while (!host.Wait(TimeSpan.Zero))
            {
                if (stop.IsCancellationRequested || CurrentSession() != session)
                {
                    // Asking first lets it tell viewers it will be back, and finish the log.
                    if (connected.IsCompletedSuccessfully)
                    {
                        try { await control.WriteAsync(Encoding.ASCII.GetBytes("quit\n"), CancellationToken.None); }
                        catch (IOException) { /* Already gone. */ }
                    }
                    var asked = Stopwatch.GetTimestamp();
                    while (!host.Wait(TimeSpan.Zero) && Stopwatch.GetElapsedTime(asked) < QuitTime) await Task.Delay(50, CancellationToken.None);
                    log($"Host app {(host.Wait(TimeSpan.Zero) ? "closed" : "stopped by force")} in session {session}.");
                    return true;
                }
                await Pause(TimeSpan.FromMilliseconds(500), stop);
            }
            await give.CancelAsync();
            log($"Host app ended by itself with code {host.ExitCode}.");
            return false;
        }
    }

    private async Task Pause(TimeSpan time, CancellationToken stop)
    {
        try { await changed.WaitAsync(time, stop); }
        catch (OperationCanceledException) { /* Stopping. */ }
    }
}
