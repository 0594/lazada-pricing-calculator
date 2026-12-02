using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Lazada 定价计算器")]
[assembly: AssemblyDescription("Lazada 跨境定价计算器（LGS / Global Plus，局域网可用）")]
[assembly: AssemblyProduct("Lazada 定价计算器")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

static class Program
{
    const string MutexName = "Global\\LazadaPricingCalcHost_v1";
    const string RuleName = "Lazada Pricing Calculator 18765-18784";
    const int BasePort = 18765;

    static NotifyIcon tray;
    static TcpListener listener;
    static int port = BasePort;
    static volatile bool running = true;
    static byte[] page;
    static string localUrl { get { return "http://127.0.0.1:" + port + "/"; } }
    static string lanUrl { get { return "http://" + LanIp() + ":" + port + "/"; } }

    [STAThread]
    static void Main(string[] args)
    {
        bool noOpen = Array.IndexOf(args, "--noopen") >= 0;
        bool noFw = Array.IndexOf(args, "--nofw") >= 0;

        if (Array.IndexOf(args, "--fwsetup") >= 0)
        {
            if (IsAdmin()) AddFirewallRule();
            return;
        }

        bool created;
        using (var mutex = new Mutex(true, MutexName, out created))
        {
            if (!created)
            {
                OpenBrowser(ReadPortFile());
                return;
            }

            page = ReadResource("app.html");
            if (page == null) { MessageBox.Show("内置页面资源缺失，无法启动。", "Lazada 定价计算器"); return; }

            if (!StartServer())
            {
                MessageBox.Show("本机 18765-18784 端口都被占用，无法启动。", "Lazada 定价计算器");
                return;
            }

            if (!noFw) EnsureFirewall();
            WritePortFile(port);
            BuildTray();
            if (!noOpen) OpenBrowser(localUrl);

            Application.Run();

            running = false;
            try { if (listener != null) listener.Stop(); } catch { }
            if (tray != null) { tray.Visible = false; tray.Dispose(); }
        }
    }

    static byte[] ReadResource(string name)
    {
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        {
            if (s == null) return null;
            using (var ms = new MemoryStream())
            {
                s.CopyTo(ms);
                return ms.ToArray();
            }
        }
    }

    static bool StartServer()
    {
        for (int p = BasePort; p < BasePort + 20; p++)
        {
            try
            {
                var l = new TcpListener(IPAddress.Any, p);
                l.Start();
                listener = l;
                port = p;
                var t = new Thread(ServeLoop);
                t.IsBackground = true;
                t.Start();
                return true;
            }
            catch (SocketException) { }
        }
        return false;
    }

    static void ServeLoop()
    {
        while (running)
        {
            TcpClient client;
            try { client = listener.AcceptTcpClient(); }
            catch { break; }
            ThreadPool.QueueUserWorkItem(delegate (object o) { Handle((TcpClient)o); }, client);
        }
    }

    static readonly object configLock = new object();

    static string ConfigPath
    {
        get { return Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "config.json"); }
    }

    static void Handle(TcpClient client)
    {
        try
        {
            using (client)
            {
                client.ReceiveTimeout = 4000;
                client.SendTimeout = 4000;
                var stream = client.GetStream();

                var head = new MemoryStream();
                var buf = new byte[4096];
                int headerEnd = -1;
                while (head.Length < 65536)
                {
                    int n = stream.Read(buf, 0, buf.Length);
                    if (n <= 0) break;
                    head.Write(buf, 0, n);
                    var text = Encoding.ASCII.GetString(head.ToArray());
                    headerEnd = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                    if (headerEnd >= 0) break;
                }
                if (headerEnd < 0) return;

                byte[] all = head.ToArray();
                string header = Encoding.ASCII.GetString(all, 0, headerEnd);
                string[] lines = header.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                string requestLine = lines.Length > 0 ? lines[0] : "";
                string method = "GET";
                string path = "/";
                string[] parts = requestLine.Split(' ');
                if (parts.Length >= 3)
                {
                    method = parts[0].ToUpperInvariant();
                    path = parts[1];
                }

                int contentLength = 0;
                for (int i = 1; i < lines.Length; i++)
                {
                    int colon = lines[i].IndexOf(':');
                    if (colon <= 0) continue;
                    if (lines[i].Substring(0, colon).Trim().Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
                    {
                        int.TryParse(lines[i].Substring(colon + 1).Trim(), out contentLength);
                    }
                }
                if (contentLength < 0) contentLength = 0;
                if (contentLength > 8 * 1024 * 1024) contentLength = 8 * 1024 * 1024;

                byte[] body = new byte[contentLength];
                int already = all.Length - (headerEnd + 4);
                if (already > 0)
                {
                    int copy = Math.Min(already, contentLength);
                    Buffer.BlockCopy(all, headerEnd + 4, body, 0, copy);
                }
                int read = Math.Min(Math.Max(0, already), contentLength);
                while (read < contentLength)
                {
                    int n = stream.Read(body, read, contentLength - read);
                    if (n <= 0) break;
                    read += n;
                }
                if (read < contentLength) Array.Resize(ref body, read);

                if (method == "GET" && (path == "/" || path.StartsWith("/index.html") || path.StartsWith("/?")))
                {
                    WriteResponse(stream, "200 OK", "text/html; charset=utf-8", page);
                }
                else if (method == "GET" && path == "/config.json")
                {
                    EnsureConfigFile();
                    byte[] data;
                    lock (configLock) { data = File.ReadAllBytes(ConfigPath); }
                    WriteResponse(stream, "200 OK", "application/json; charset=utf-8", data);
                }
                else if (method == "POST" && path == "/api/config")
                {
                    string json = Encoding.UTF8.GetString(body).Trim();
                    if (!json.StartsWith("{") || !json.EndsWith("}"))
                    {
                        WriteResponse(stream, "400 Bad Request", "application/json; charset=utf-8",
                            Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"body must be a JSON object\"}"));
                    }
                    else
                    {
                        try
                        {
                            WriteConfig(body);
                            string stamp = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss");
                            WriteResponse(stream, "200 OK", "application/json; charset=utf-8",
                                Encoding.UTF8.GetBytes("{\"ok\":true,\"updatedAt\":\"" + stamp + "\",\"bytes\":" + body.Length + "}"));
                        }
                        catch
                        {
                            WriteResponse(stream, "500 Internal Server Error", "application/json; charset=utf-8",
                                Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"config write failed\"}"));
                        }
                    }
                }
                else if (path == "/favicon.ico")
                {
                    WriteResponse(stream, "204 No Content", "text/plain", new byte[0]);
                }
                else
                {
                    WriteResponse(stream, "404 Not Found", "text/plain; charset=utf-8",
                        Encoding.UTF8.GetBytes("404"));
                }
            }
        }
        catch { }
    }

    static void EnsureConfigFile()
    {
        try
        {
            lock (configLock)
            {
                if (File.Exists(ConfigPath)) return;
                string empty = "{\"version\":1,\"updatedAt\":\"\",\"settings\":{},\"cards\":{},\"meta\":{}}";
                File.WriteAllBytes(ConfigPath, Encoding.UTF8.GetBytes(empty));
            }
        }
        catch { }
    }

    static void WriteConfig(byte[] body)
    {
        lock (configLock)
        {
            string tmp = ConfigPath + ".tmp";
            File.WriteAllBytes(tmp, body);
            if (File.Exists(ConfigPath))
            {
                try { File.Copy(ConfigPath, ConfigPath + ".bak", true); } catch { }
                try { File.Replace(tmp, ConfigPath, null); }
                catch
                {
                    File.Copy(tmp, ConfigPath, true);
                    try { File.Delete(tmp); } catch { }
                }
            }
            else
            {
                File.Move(tmp, ConfigPath);
            }
        }
    }

    static void WriteResponse(NetworkStream stream, string status, string contentType, byte[] body)
    {
        var header = "HTTP/1.1 " + status + "\r\n" +
                     "Content-Type: " + contentType + "\r\n" +
                     "Content-Length: " + body.Length + "\r\n" +
                     "Cache-Control: no-store\r\n" +
                     "X-Lazada-Config: 1\r\n" +
                     "Connection: close\r\n\r\n";
        var hb = Encoding.ASCII.GetBytes(header);
        stream.Write(hb, 0, hb.Length);
        if (body.Length > 0) stream.Write(body, 0, body.Length);
        stream.Flush();
    }

    /* ---------- 防火墙 ---------- */

    static void EnsureFirewall()
    {
        if (FirewallRuleExists()) return;
        if (IsAdmin()) { AddFirewallRule(); return; }
        try
        {
            var psi = new ProcessStartInfo(Application.ExecutablePath, "--fwsetup");
            psi.UseShellExecute = true;
            psi.Verb = "runas";
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            Process.Start(psi);
        }
        catch { }
    }

    static bool FirewallRuleExists()
    {
        string outp = RunNetsh("advfirewall firewall show rule name=\"" + RuleName + "\"");
        return outp != null && outp.Contains("18765");
    }

    static void AddFirewallRule()
    {
        RunNetsh("advfirewall firewall add rule name=\"" + RuleName + "\" dir=in action=allow protocol=TCP localport=18765-18784 profile=any enable=yes");
    }

    static string RunNetsh(string args)
    {
        try
        {
            var psi = new ProcessStartInfo("netsh", args)
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            };
            using (var p = Process.Start(psi))
            {
                string o = p.StandardOutput.ReadToEnd();
                p.StandardError.ReadToEnd();
                p.WaitForExit(4000);
                return o;
            }
        }
        catch { return null; }
    }

    static bool IsAdmin()
    {
        try
        {
            using (var id = WindowsIdentity.GetCurrent())
                return new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator);
        }
        catch { return false; }
    }

    /* ---------- 局域网地址 ---------- */

    static string LanIp()
    {
        string fallback = null;
        try
        {
            foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != OperationalStatus.Up) continue;
                if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                foreach (var ua in ni.GetIPProperties().UnicastAddresses)
                {
                    if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                    string s = ua.Address.ToString();
                    if (s.StartsWith("169.254.")) continue;
                    if (fallback == null) fallback = s;
                    if (s.StartsWith("192.168.") || s.StartsWith("10.") || Is172Private(s)) return s;
                }
            }
        }
        catch { }
        return fallback ?? "127.0.0.1";
    }

    static bool Is172Private(string s)
    {
        if (!s.StartsWith("172.")) return false;
        int i = s.IndexOf('.', 4);
        if (i < 0) return false;
        int second;
        if (!int.TryParse(s.Substring(4, i - 4), out second)) return false;
        return second >= 16 && second <= 31;
    }

    /* ---------- 托盘 ---------- */

    static void BuildTray()
    {
        tray = new NotifyIcon();
        var iconStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.ico");
        tray.Icon = iconStream != null ? new Icon(iconStream) : SystemIcons.Application;
        tray.Text = "Lazada 定价计算器";

        var menu = new ContextMenuStrip();
        menu.Items.Add("打开计算器（本机）", null, delegate { OpenBrowser(localUrl); });
        menu.Items.Add("复制局域网地址", null, delegate
        {
            try { Clipboard.SetText(lanUrl); } catch { }
        });
        menu.Items.Add("复制本机地址", null, delegate
        {
            try { Clipboard.SetText(localUrl); } catch { }
        });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出", null, delegate
        {
            running = false;
            try { listener.Stop(); } catch { }
            tray.Visible = false;
            Application.Exit();
        });
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { OpenBrowser(localUrl); };
        tray.Visible = true;
        tray.ShowBalloonTip(3500, "Lazada 定价计算器",
            "本机 " + localUrl + "\n局域网 " + lanUrl + "\n（右键托盘图标可复制地址 / 退出）",
            ToolTipIcon.Info);
    }

    static string PortFile
    {
        get { return Path.Combine(Path.GetTempPath(), "lazada_calc_port.txt"); }
    }

    static void WritePortFile(int p)
    {
        try { File.WriteAllText(PortFile, p.ToString()); } catch { }
    }

    static string ReadPortFile()
    {
        try
        {
            int p;
            if (int.TryParse(File.ReadAllText(PortFile).Trim(), out p) && p > 0 && p < 65536)
                return "http://127.0.0.1:" + p + "/";
        }
        catch { }
        return "http://127.0.0.1:" + BasePort + "/";
    }

    static void OpenBrowser(string u)
    {
        try { Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); } catch { }
    }
}
