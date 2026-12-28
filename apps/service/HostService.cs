using System.Diagnostics;
using System.ServiceProcess;
using Microsoft.Win32;

namespace Morrow.Platform;

internal sealed class HostService : ServiceBase
{
    public const string Name = "MorrowSvc";
    public const string SettingsKey = @"SOFTWARE\Morrow";
    private readonly CancellationTokenSource stop = new();
    private Supervisor? supervisor;
    private Task running = Task.CompletedTask;

    public HostService()
    {
        ServiceName = Name;
        CanShutdown = true;
        CanHandleSessionChangeEvent = true;
    }

    protected override void OnStart(string[] args)
    {
        var hostApp = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "Morrow.exe"));
        // Only administrators can write here. For companies running their own server.
        var server = Registry.LocalMachine.OpenSubKey(SettingsKey)?.GetValue("Server") as string;
        supervisor = new Supervisor(hostApp, server is null ? [] : [$"--server={server}"], Log);
        running = supervisor.Run(stop.Token);
    }

    protected override void OnSessionChange(SessionChangeDescription change) => supervisor?.SessionChanged();

    protected override void OnStop() => Finish();
    protected override void OnShutdown() => Finish();

    private void Finish()
    {
        stop.Cancel();
        running.Wait(TimeSpan.FromSeconds(10));
    }

    private void Log(string message)
    {
        try { EventLog.WriteEntry(message, EventLogEntryType.Information); }
        catch (Exception) { /* A full or broken event log is no reason to stop working. */ }
    }
}
