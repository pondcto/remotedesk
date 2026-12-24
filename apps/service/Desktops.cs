namespace RemoteMorrow.Service;

/// <summary>
/// Windows shows administrator prompts and the lock and sign-in screens on a desktop of their own.
/// A thread sees and controls only the one it is attached to, so whoever wants to keep up has to follow.
/// </summary>
internal static unsafe class Desktops
{
    [ThreadStatic] private static nint current;

    /// <summary>Moves this thread to the desktop that is showing. The thread must not own any windows.</summary>
    public static void Follow()
    {
        var desktop = Native.OpenInputDesktop(0, false, Native.MaximumAllowed);
        if (desktop == 0) return; // Not ours to touch, which is normal without system rights.
        if (Name(desktop) == Name(current) || !Native.SetThreadDesktop(desktop))
        {
            Native.CloseDesktop(desktop);
            return;
        }
        if (current != 0) Native.CloseDesktop(current);
        current = desktop;
    }

    public static string Showing()
    {
        var desktop = Native.OpenInputDesktop(0, false, 1 /* DESKTOP_READOBJECTS */);
        if (desktop == 0) return "Winlogon"; // Only the protected desktop refuses us.
        try { return Name(desktop); }
        finally { Native.CloseDesktop(desktop); }
    }

    private static string Name(nint desktop)
    {
        if (desktop == 0) return "";
        var buffer = stackalloc char[256];
        return Native.GetUserObjectInformation(desktop, 2, buffer, 512, out _) ? new string(buffer) : "";
    }
}
