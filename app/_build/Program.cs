// 睦子米控制台 · 独立窗口程序（WinForms + WebView2）
//  · 启动时确保面板宿主（6702）在跑，必要时拉起机器人
//  · 窗口内嵌 Edge 内核，无地址栏/标签页，任务栏独立图标
//  · 托盘常驻：打开窗口 / 刷新 / 退出
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    static string Root;
    static Form Win;
    static WebView2 View;
    static NotifyIcon Tray;
    static string PanelUrl;
    static bool realExit = false;
    static bool trayTipShown = false;

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);

    [STAThread]
    static void Main()
    {
        bool created;
        using (var mutex = new Mutex(true, "MutsumiPanelApp", out created))
        {
            if (!created)
            {
                // 已经在跑：把已有窗口叫回来（用户可能是从托盘收起后双击了图标）
                IntPtr h = FindWindow(null, "睦子米 · 控制台");
                if (h != IntPtr.Zero)
                {
                    ShowWindow(h, 5);   // SW_SHOW
                    ShowWindow(h, 9);   // SW_RESTORE
                    SetForegroundWindow(h);
                }
                else
                {
                    MessageBox.Show("睦子米控制台已经在运行（可能还在启动中），稍等一下。", "睦子米 · 控制台",
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                return;
            }

            try { SetProcessDPIAware(); } catch (Exception) { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            Root = FindRoot();
            if (Root == null)
            {
                MessageBox.Show("找不到睦子米目录（没看到 config.yaml）。\n请把本程序放在 M:\\睦子米\\app\\ 下。",
                    "睦子米 · 控制台", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            int port = ReadPanelPort();
            PanelUrl = "http://127.0.0.1:" + port + "/";

            EnsurePanel(port);
            EnsureBot();

            BuildWindow();
            Application.Run(Win);

            if (Tray != null) { Tray.Visible = false; Tray.Dispose(); }
        }
    }

    // ---------------- 基础设施 ----------------
    static string FindRoot()
    {
        DirectoryInfo dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
        for (int i = 0; i < 5 && dir != null; i++)
        {
            if (File.Exists(Path.Combine(dir.FullName, "config.yaml")) &&
                Directory.Exists(Path.Combine(dir.FullName, "panel")))
                return dir.FullName;
            dir = dir.Parent;
        }
        return null;
    }

    static bool PortUp(int port)
    {
        try
        {
            using (TcpClient c = new TcpClient())
            {
                IAsyncResult ar = c.BeginConnect("127.0.0.1", port, null, null);
                bool ok = ar.AsyncWaitHandle.WaitOne(300);
                if (!ok) return false;
                c.EndConnect(ar);
                return true;
            }
        }
        catch (Exception) { return false; }
    }

    static void StartHidden(string file, string args, string workdir)
    {
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo(file, args);
            psi.WorkingDirectory = workdir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            Process.Start(psi);
        }
        catch (Exception) { }
    }

    static int ReadPanelPort()
    {
        try
        {
            string f = Path.Combine(Root, "panel-data", "panel-port.txt");
            if (File.Exists(f))
            {
                string t = File.ReadAllText(f).Trim();
                int p;
                if (int.TryParse(t, out p) && p > 0) return p;
            }
        }
        catch (Exception) { }
        return 6702;
    }

    static void EnsurePanel(int port)
    {
        if (PortUp(port)) return;
        StartHidden(ResolveNode(), "tools\\panel-host.js", Root);
        for (int i = 0; i < 50; i++)
        {
            Thread.Sleep(400);
            if (PortUp(port)) return;
        }
    }

    // 优先用安装包自带的 Node（NapCat\node.exe），没装 Node 的机器也能拉起控制台
    static string ResolveNode()
    {
        string[] cands = new string[]
        {
            Path.Combine(Root, "node.exe"),
            Path.Combine(Root, "NapCat", "node.exe"),
            Path.Combine(Root, "tools", "node", "node.exe")
        };
        foreach (string c in cands)
        {
            try { if (File.Exists(c)) return c; } catch (Exception) { }
        }
        return "node.exe";
    }

    static void EnsureBot()
    {
        if (PortUp(6700)) return;
        StartHidden("powershell.exe",
            "-NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(Root, "tools", "bot-service.ps1") + "\"",
            Root);
    }

    // ---------------- 窗口 ----------------
    static void BuildWindow()
    {
        Win = new Form();
        Win.Text = "睦子米 · 控制台";
        // 默认窗口：按可用桌面的 92% 取，上限 1920×1200（大屏下尽量给内容区留高度）
        Rectangle wa = Screen.PrimaryScreen.WorkingArea;
        int winW = Math.Min(1920, (int)(wa.Width * 0.92));
        int winH = Math.Min(1200, (int)(wa.Height * 0.92));
        Win.Size = new Size(Math.Max(1200, winW), Math.Max(760, winH));
        Win.MinimumSize = new Size(1080, 680);
        Win.StartPosition = FormStartPosition.CenterScreen;
        Win.BackColor = Color.FromArgb(20, 22, 26);
        try
        {
            string ico = Path.Combine(Root, "睦.ico");
            if (File.Exists(ico)) Win.Icon = new Icon(ico);
        }
        catch (Exception) { }

        View = new WebView2();
        View.Dock = DockStyle.Fill;
        View.DefaultBackgroundColor = Color.FromArgb(20, 22, 26);
        Win.Controls.Add(View);

        Win.Shown += async delegate
        {
            try
            {
                string dataDir = Path.Combine(Root, "panel-data", "app-webview2");
                Directory.CreateDirectory(dataDir);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, dataDir, null);
                await View.EnsureCoreWebView2Async(env);

                CoreWebView2Settings st = View.CoreWebView2.Settings;
                st.AreDefaultContextMenusEnabled = false;
                st.IsStatusBarEnabled = false;
                st.IsZoomControlEnabled = false;
                st.AreDevToolsEnabled = true;

                View.CoreWebView2.NavigationCompleted += delegate(object s2, CoreWebView2NavigationCompletedEventArgs e2)
                {
                    if (!e2.IsSuccess)
                    {
                        MessageBox.Show("页面没能加载：" + e2.WebErrorStatus + "\n\n控制器可能还没起来，稍等几秒按 F5 或在托盘里点「刷新」。",
                            "睦子米 · 控制台", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                };

                View.Source = new Uri(PanelUrl);
            }
            catch (Exception ex)
            {
                MessageBox.Show("WebView2 初始化失败：" + ex.Message +
                    "\n\n请确认这台机器装有 Microsoft Edge WebView2 Runtime（Windows 10/11 一般自带）。",
                    "睦子米 · 控制台", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        };

        Win.KeyPreview = true;
        SetupTray();
        Win.FormClosing += delegate(object s, FormClosingEventArgs e)
        {
            // 点 X 不退出，收到托盘；托盘里的「退出程序」才是真退出
            if (!realExit)
            {
                e.Cancel = true;
                Win.Hide();
                if (!trayTipShown && Tray != null)
                {
                    trayTipShown = true;
                    Tray.ShowBalloonTip(2000, "睦子米控制台", "已收起到托盘，双击图标可以重新打开。", ToolTipIcon.Info);
                }
            }
        };
        Win.FormClosed += delegate
        {
            if (Tray != null) { Tray.Visible = false; Tray.Dispose(); Tray = null; }
        };
    }

    static void SetupTray()
    {
        Tray = new NotifyIcon();
        try
        {
            string ico = Path.Combine(Root, "睦.ico");
            Tray.Icon = File.Exists(ico) ? new Icon(ico) : SystemIcons.Application;
        }
        catch (Exception) { Tray.Icon = SystemIcons.Application; }
        Tray.Text = "睦子米控制台";
        Tray.Visible = true;

        ContextMenuStrip menu = new ContextMenuStrip();
        menu.Items.Add("打开窗口", null, delegate { ShowWin(); });
        menu.Items.Add("刷新页面", null, delegate { try { View.CoreWebView2.Reload(); } catch (Exception) { } });
        menu.Items.Add("在浏览器打开", null, delegate { try { Process.Start(PanelUrl); } catch (Exception) { } });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出程序", null, delegate { realExit = true; Win.Close(); });
        Tray.ContextMenuStrip = menu;
        Tray.DoubleClick += delegate { ShowWin(); };
    }

    static void ShowWin()
    {
        Win.Show();
        Win.WindowState = FormWindowState.Normal;
        Win.Activate();
    }
}
