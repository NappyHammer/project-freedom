using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Security.Cryptography.X509Certificates;
using System.Threading;
using System.Windows.Forms;

internal sealed class FreedomTrayContext : ApplicationContext
{
    private readonly NotifyIcon tray;
    private Process host;
    private readonly string installDirectory;
    private readonly string dashboardUrl = "https://localhost:8765";
    private readonly string logFile;
    private readonly SynchronizationContext uiContext;
    private bool stopping;

    public FreedomTrayContext()
    {
        installDirectory = AppDomain.CurrentDomain.BaseDirectory;
        string dataDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            ".project-freedom");
        string logsDirectory = Path.Combine(dataDirectory, "logs");
        Directory.CreateDirectory(logsDirectory);
        logFile = Path.Combine(logsDirectory, "desktop.log");
        uiContext = new WindowsFormsSynchronizationContext();

        ContextMenuStrip menu = new ContextMenuStrip();
        menu.Items.Add("Open Project Freedom", null, delegate { OpenDashboard(); });
        menu.Items.Add("View activity log", null, delegate { OpenLog(); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Stop Project Freedom", null, delegate { ExitThread(); });

        tray = new NotifyIcon();
        tray.Icon = SystemIcons.Application;
        tray.Text = "Project Freedom";
        tray.ContextMenuStrip = menu;
        tray.Visible = true;
        tray.DoubleClick += delegate { OpenDashboard(); };

        ProcessStartInfo start = new ProcessStartInfo();
        start.FileName = Path.Combine(installDirectory, "node.exe");
        start.Arguments = "\"" + Path.Combine(installDirectory, "desktop", "start.js") + "\"";
        start.WorkingDirectory = installDirectory;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.WindowStyle = ProcessWindowStyle.Hidden;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;

        try
        {
            host = new Process();
            host.StartInfo = start;
            host.EnableRaisingEvents = true;
            host.OutputDataReceived += OnOutput;
            host.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { WriteLog(e.Data); };
            host.Exited += delegate
            {
                if (!stopping && uiContext != null)
                    uiContext.Post(delegate(object state) {
                        tray.ShowBalloonTip(5000, "Project Freedom stopped",
                            "The desktop host exited. Check the activity log for details.",
                            ToolTipIcon.Warning);
                    }, null);
            };
            if (!host.Start()) throw new InvalidOperationException("The desktop host process did not start.");
            host.BeginOutputReadLine();
            host.BeginErrorReadLine();
            tray.ShowBalloonTip(3500, "Project Freedom is running",
                "The secure desktop host is starting. Use this tray icon to open or stop it.",
                ToolTipIcon.Info);
        }
        catch (Exception error)
        {
            MessageBox.Show("Project Freedom could not start.\n\n" + error.Message,
                "Project Freedom", MessageBoxButtons.OK, MessageBoxIcon.Error);
            ExitThread();
        }
    }

    private void OnOutput(object sender, DataReceivedEventArgs e)
    {
        if (String.IsNullOrEmpty(e.Data)) return;
        const string prefix = "OWNER TOKEN (copy it now; it will not be shown again): ";
        if (e.Data.StartsWith(prefix, StringComparison.Ordinal))
        {
            string token = e.Data.Substring(prefix.Length).Trim();
            if (uiContext != null)
                uiContext.Post(delegate(object state) {
                    MessageBox.Show("This is your one-time desktop owner token. Save it somewhere private.\n\n" +
                        token + "\n\nIt is also stored in your private Windows profile.",
                        "Project Freedom — save owner token",
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                }, null);
            return;
        }
        WriteLog(e.Data);
    }

    private void WriteLog(string line)
    {
        if (String.IsNullOrEmpty(line)) return;
        try { File.AppendAllText(logFile, DateTime.UtcNow.ToString("o") + " " + line + Environment.NewLine); }
        catch { }
    }

    private void OpenDashboard()
    {
        try { Process.Start(new ProcessStartInfo(dashboardUrl) { UseShellExecute = true }); }
        catch (Exception error) {
            MessageBox.Show("Could not open the dashboard.\n" + error.Message,
                "Project Freedom", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void OpenLog()
    {
        try { Process.Start(new ProcessStartInfo(logFile) { UseShellExecute = true }); }
        catch (Exception error) {
            MessageBox.Show("Could not open the activity log.\n" + error.Message,
                "Project Freedom", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    protected override void ExitThreadCore()
    {
        stopping = true;
        try
        {
            if (host != null && !host.HasExited)
            {
                host.Kill();
                host.WaitForExit(5000);
            }
        }
        catch { }
        if (tray != null) { tray.Visible = false; tray.Dispose(); }
        if (host != null) host.Dispose();
        base.ExitThreadCore();
    }
}

internal static class FreedomLauncher
{
    private static int RunSmokeTest()
    {
        string installDirectory = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(installDirectory, "node.exe");
        string entry = Path.Combine(installDirectory, "desktop", "start.js");
        int port;
        if (!Int32.TryParse(Environment.GetEnvironmentVariable("FREEDOM_DESKTOP_PORT"), out port) ||
            port < 1 || port > 65535 || !File.Exists(node) || !File.Exists(entry))
        {
            Console.Error.WriteLine("Smoke test requires a valid FREEDOM_DESKTOP_PORT and packaged Node runtime.");
            return 2;
        }

        Process host = null;
        try
        {
            ProcessStartInfo start = new ProcessStartInfo();
            start.FileName = node;
            start.Arguments = "\"" + entry + "\"";
            start.WorkingDirectory = installDirectory;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WindowStyle = ProcessWindowStyle.Hidden;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            start.EnvironmentVariables["FREEDOM_NO_OPEN_BROWSER"] = "1";
            host = new Process();
            host.StartInfo = start;
            host.EnableRaisingEvents = true;
            host.OutputDataReceived += delegate { };
            host.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                if (!String.IsNullOrEmpty(e.Data)) Console.Error.WriteLine(e.Data);
            };
            if (!host.Start()) throw new InvalidOperationException("Desktop host did not start.");
            host.BeginOutputReadLine();
            host.BeginErrorReadLine();

            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            ServicePointManager.ServerCertificateValidationCallback =
                delegate(object sender, X509Certificate certificate, X509Chain chain, System.Net.Security.SslPolicyErrors errors) { return true; };

            string baseUrl = "https://127.0.0.1:" + port;
            bool healthy = false;
            for (int attempt = 0; attempt < 40; attempt++)
            {
                if (host.HasExited) throw new InvalidOperationException("Desktop host exited before becoming healthy.");
                try
                {
                    HttpWebRequest request = (HttpWebRequest)WebRequest.Create(baseUrl + "/health");
                    request.Timeout = 1500;
                    request.ReadWriteTimeout = 1500;
                    using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                    using (StreamReader reader = new StreamReader(response.GetResponseStream()))
                    {
                        string body = reader.ReadToEnd();
                        if ((int)response.StatusCode == 200 &&
                            body.Contains("\"ok\":true") &&
                            body.Contains("\"runtime\":\"project-freedom-desktop\""))
                        {
                            healthy = true;
                            break;
                        }
                    }
                }
                catch (WebException) { Thread.Sleep(500); }
            }
            if (!healthy) throw new InvalidOperationException("Desktop host did not pass its HTTPS health check.");

            HttpWebRequest dashboardRequest = (HttpWebRequest)WebRequest.Create(baseUrl + "/");
            dashboardRequest.Timeout = 5000;
            using (HttpWebResponse response = (HttpWebResponse)dashboardRequest.GetResponse())
            using (StreamReader reader = new StreamReader(response.GetResponseStream()))
            {
                if ((int)response.StatusCode != 200 ||
                    !reader.ReadToEnd().Contains("Project Freedom"))
                    throw new InvalidOperationException("Desktop dashboard smoke test failed.");
            }
            host.Kill();
            if (!host.WaitForExit(5000)) throw new InvalidOperationException("Desktop host did not stop after the launcher requested shutdown.");
            Console.WriteLine("Windows tray launcher started the packaged host, verified HTTPS health and dashboard, and stopped the host cleanly.");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.ToString());
            return 1;
        }
        finally
        {
            if (host != null)
            {
                try
                {
                    if (!host.HasExited) { host.Kill(); host.WaitForExit(5000); }
                }
                catch { }
                host.Dispose();
            }
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args != null && args.Length == 1 && args[0] == "--smoke-test")
            return RunSmokeTest();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new FreedomTrayContext());
        return 0;
    }
}
