using System.ServiceProcess;
using RemoteMorrow.Service;

// Windows starts this without arguments. Everything else is for the installer, the host app and developers.
try
{
    switch (args.FirstOrDefault())
    {
        case null:
            ServiceBase.Run(new HostService());
            return 0;
        case "input":
            return InputHelper.Run();
        case "capture":
            return ScreenCapture.Run(args[1..]);
        case "run-as-user":
            return UserProcess.Run(args[1..]);
        case "install":
            return Setup.Install();
        case "uninstall":
            return Setup.Uninstall(purge: args.Contains("--purge"));
        case "console":
            // The service's job without the service: same supervision, as the current user, until Enter or end of input.
            using (var stop = new CancellationTokenSource())
            {
                var run = new Supervisor(args[1], args[2..], Console.Error.WriteLine).Run(stop.Token);
                await Task.WhenAny(run, Task.Run(Console.In.ReadLine));
                stop.Cancel();
                await run;
            }
            return 0;
        default:
            Console.Error.WriteLine("Commands: install, uninstall [--purge], console <host app> [arguments]");
            return 2;
    }
}
catch (Exception e)
{
    Console.Error.WriteLine(e.Message);
    return 1;
}
