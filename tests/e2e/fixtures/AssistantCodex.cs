using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

class AssistantCodex {
    [DllImport("kernel32.dll")]
    static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr window);

    static int Main(string[] args) {
        var state = Environment.GetEnvironmentVariable("SUPERWIKI_TEST_CODEX_STATE");
        if (IsWindowVisible(GetConsoleWindow())) {
            File.WriteAllText(state + ".visible", String.Join(" ", args));
        }
        if (Array.IndexOf(args, "mcp") >= 0) {
            Console.WriteLine("[]");
            return 0;
        }
        if (args.Length == 0 || args[0] != "exec") return 1;
        if (File.Exists(state + ".hold")) {
            File.WriteAllText(state + ".pid", Process.GetCurrentProcess().Id.ToString());
            for (int i = 0; i < 600 && File.Exists(state + ".hold"); i++) Thread.Sleep(100);
            return 1;
        }
        Console.Error.WriteLine("error: unexpected argument '--output-schema' found");
        Console.Error.WriteLine("Usage: codex exec [OPTIONS]");
        Console.Error.WriteLine("For more information, try '--help'.");
        return 2;
    }
}
