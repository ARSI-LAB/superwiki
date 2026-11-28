// execFile on Windows needs a native program. Preserve the original command line,
// stdin, stdout and exit status without passing GitHub arguments through cmd.exe.
using System;
using System.Diagnostics;
using System.IO;

class GhLauncher {
    static int Main() {
        var command = Environment.CommandLine.TrimStart();
        var end = command.StartsWith("\"")
            ? command.IndexOf('"', 1) + 1
            : command.IndexOfAny(new char[] { ' ', '\t' });
        var arguments = end < 0 ? "" : command.Substring(end);
        var script = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "gh.mjs");
        var start = new ProcessStartInfo("node.exe", "\"" + script + "\"" + arguments);
        start.UseShellExecute = false;
        using (var child = Process.Start(start)) {
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}
