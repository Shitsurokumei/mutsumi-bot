// 睦子米 · 桌面桌宠（无边框透明 + WebView2 渲染 Live2D）
// 依赖：同目录下的 Microsoft.Web.WebView2.*.dll、WebView2Loader.dll，以及本机 WebView2 运行时
// 行为：加载 http://127.0.0.1:6702/pet/index.html?overlay=1
//      按住拖动窗口、点一下说话、托盘菜单、位置记忆（panel-data/pet.json）
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class PetApp
{
    const string URL = "http://127.0.0.1:6702/pet/index.html?overlay=1";
    static Form win;
    static WebView2 web;
    static NotifyIcon tray;
    static string cfgPath;
    static int px = -1, py = -1;
    static bool clickThrough = false, topMost = true;

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    const uint LWA_COLORKEY = 0x1;

    // 把 WebView2 的渲染窗口做成色键分层：品红像素透明，模型像素保留
    static void MakeWebViewTransparent()
    {
        try
        {
            IntPtr target = IntPtr.Zero;
            int n = 0;
            EnumChildWindows(win.Handle, delegate (IntPtr h, IntPtr l)
            {
                var sb = new StringBuilder(256);
                GetClassName(h, sb, 256);
                string cls = sb.ToString();
                if (cls.IndexOf("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    int ex = GetWindowLong(h, GWL_EXSTYLE);
                    SetWindowLong(h, GWL_EXSTYLE, ex | WS_EX_LAYERED);
                    bool ok = SetLayeredWindowAttributes(h, 0x00FF00FF, 0, LWA_COLORKEY);
                    n++;
                    if (target == IntPtr.Zero) target = h;
                    Log("transparent: " + cls + " hwnd=" + h + " ok=" + ok);
                }
                return true;
            }, IntPtr.Zero);

            if (target == IntPtr.Zero) { Log("transparent: 没找到 WebView2 子窗口"); return; }
            Log("transparent: 共处理 " + n + " 个窗口");
        }
        catch (Exception ex) { Log("transparent fail: " + ex.Message); }
    }

    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int i, int v);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    const uint SWP_NOMOVE = 0x2, SWP_NOSIZE = 0x1, SWP_SHOWWINDOW = 0x40;
    const int GWL_EXSTYLE = -20, WS_EX_TRANSPARENT = 0x20, WS_EX_LAYERED = 0x80000;

    static string Root { get { return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'); } }

    static Region RoundRegion(Size s, int r)
    {
        var p = new System.Drawing.Drawing2D.GraphicsPath();
        p.AddArc(0, 0, r, r, 180, 90);
        p.AddArc(s.Width - r, 0, r, r, 270, 90);
        p.AddArc(s.Width - r, s.Height - r, r, r, 0, 90);
        p.AddArc(0, s.Height - r, r, r, 90, 90);
        p.CloseFigure();
        return new Region(p);
    }

    static void Log(string s)
    {
        try
        {
            string dir = Path.Combine(Root, "logs");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "pet.log"), DateTime.Now.ToString("HH:mm:ss") + " " + s + "\r\n", new UTF8Encoding(false));
        }
        catch (Exception) { }
    }


    [STAThread]
    static void Main()
    {
        Log("start");
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        cfgPath = Path.Combine(Root, "panel-data", "pet.json");
        LoadPos();

        win = new Form();
        win.AutoScaleMode = AutoScaleMode.None;   // 不做 DPI 自动缩放，尺寸按物理像素算
        win.Text = "睦子米 · 桌宠";
        win.FormBorderStyle = FormBorderStyle.None;
        win.ShowInTaskbar = false;
        win.TopMost = topMost;
        win.BackColor = Color.FromArgb(234, 239, 247);
        win.StartPosition = FormStartPosition.Manual;
        win.Size = new Size(380, 560);
        win.Region = RoundRegion(win.Size, 18);
        win.Resize += delegate { win.Region = RoundRegion(win.Size, 18); };

        // 位置夹在可用工作区内（避免高 DPI / 多屏时跑到屏幕外）
        var wa = Screen.PrimaryScreen.WorkingArea;
        int x0 = px >= 0 ? px : wa.Right - 420;
        int y0 = py >= 0 ? py : wa.Bottom - 600;
        x0 = Math.Max(wa.Left, Math.Min(x0, wa.Right - win.Width));
        y0 = Math.Max(wa.Top, Math.Min(y0, wa.Bottom - win.Height));
        win.Location = new Point(x0, y0);
        Log("pos=" + x0 + "," + y0 + " wa=" + wa.Width + "x" + wa.Height);
        try { win.Icon = new Icon(Path.Combine(Root, "睦.ico")); } catch (Exception) { }

        web = new WebView2();
        web.Dock = DockStyle.Fill;
        win.Controls.Add(web);

        win.Shown += async delegate
        {
            // 句柄建立后按物理像素重设一次尺寸（避开 DPI 自动缩放）
            try
            {
                win.ClientSize = new Size(380, 560);
                Log("client size set to " + win.ClientSize.Width + "x" + win.ClientSize.Height);
            }
            catch (Exception) { }
            // 句柄建立后再强制置顶（构造时设 TopMost 经常不生效）
            try
            {
                win.TopMost = true;
                SetWindowPos(win.Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                Log("topmost enforced at " + win.Left + "," + win.Top);
            }
            catch (Exception ex) { Log("topmost fail: " + ex.Message); }

            // 前 30 秒每 3 秒复查一次置顶（WebView2 子窗口会把它压下去）
            var keeper = new Timer();
            keeper.Interval = 3000;
            int ticks = 0;
            keeper.Tick += delegate
            {
                ticks++;
                try
                {
                    win.TopMost = true;
                    SetWindowPos(win.Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                }
                catch (Exception) { }
                if (ticks >= 100000) { keeper.Stop(); keeper.Dispose(); }
            };
            keeper.Start();
            try
            {
                Log("webview init...");
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Root, "pet-data"));
                Log("env ok");
                await web.EnsureCoreWebView2Async(env);
                web.DefaultBackgroundColor = Color.FromArgb(234, 239, 247);
                web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                web.CoreWebView2.Settings.AreDevToolsEnabled = false;
                web.CoreWebView2.WebMessageReceived += OnMsg;
                web.CoreWebView2.NavigationCompleted += delegate (object s2, CoreWebView2NavigationCompletedEventArgs e2)
                {
                    Log("nav completed ok=" + e2.IsSuccess + " status=" + e2.HttpStatusCode + " err=" + e2.WebErrorStatus);
                    // WebView2 创建子窗口后会把主窗口压下去，这里再提一次
                    var t = new Timer();
                    t.Interval = 900;
                    t.Tick += delegate
                    {
                        t.Stop(); t.Dispose();
                        try
                        {
                            win.TopMost = true;
                            SetWindowPos(win.Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                            Log("topmost re-asserted");
                        }
                        catch (Exception) { }
                    };
                    t.Start();
                };
                web.CoreWebView2.ProcessFailed += delegate (object s2, CoreWebView2ProcessFailedEventArgs e2)
                {
                    Log("process failed: " + e2.ProcessFailedKind);
                };
                web.CoreWebView2.DOMContentLoaded += delegate { Log("dom loaded"); };
                web.Source = new Uri(URL);
                Log("source set: " + URL);
                MakeWebViewTransparent();
            }
            catch (Exception ex)
            {
                MessageBox.Show("桌宠启动失败：" + ex.Message, "睦子米 桌宠");
                win.Close();
            }
        };

        win.FormClosing += delegate { SavePos(); };

        BuildTray();
        Application.Run(win);
    }

    static void OnMsg(object s, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            string raw = e.TryGetWebMessageAsString();
            if (string.IsNullOrEmpty(raw)) return;
            if (raw.IndexOf("\"drag\"") >= 0)
            {
                int dx = PickInt(raw, "dx"), dy = PickInt(raw, "dy");
                win.Location = new Point(win.Left + dx, win.Top + dy);
            }
            else if (raw.IndexOf("\"click\"") >= 0)
            {
                // 预留：之后接 TTS 出声
            }
            else if (raw.IndexOf("\"log\"") >= 0)
            {
                int k = raw.IndexOf("\"msg\"");
                if (k >= 0)
                {
                    int c = raw.IndexOf(':', k);
                    if (c > 0)
                    {
                        string rest = raw.Substring(c + 1).Trim();
                        Log("js: " + rest.TrimEnd('}', '\r', '\n').Trim('"'));
                    }
                }
            }
        }
        catch (Exception) { }
    }

    static int PickInt(string json, string key)
    {
        int i = json.IndexOf("\"" + key + "\"");
        if (i < 0) return 0;
        i = json.IndexOf(':', i);
        if (i < 0) return 0;
        int j = i + 1, sign = 1;
        while (j < json.Length && (json[j] == ' ' || json[j] == '-')) { if (json[j] == '-') sign = -1; j++; }
        int v = 0;
        while (j < json.Length && char.IsDigit(json[j])) { v = v * 10 + (json[j] - '0'); j++; }
        return v * sign;
    }

    static void BuildTray()
    {
        tray = new NotifyIcon();
        try { tray.Icon = new Icon(Path.Combine(Root, "睦.ico")); } catch (Exception) { tray.Icon = SystemIcons.Application; }
        tray.Text = "睦子米 · 桌宠";
        tray.Visible = true;

        var menu = new ContextMenuStrip();
        var miShow = new ToolStripMenuItem("显示 / 隐藏");
        miShow.Click += delegate { win.Visible = !win.Visible; };
        var miTop = new ToolStripMenuItem("窗口置顶");
        miTop.Checked = topMost;
        miTop.Click += delegate { topMost = !topMost; win.TopMost = topMost; miTop.Checked = topMost; };
        var miThrough = new ToolStripMenuItem("鼠标穿透");
        miThrough.Click += delegate { SetClickThrough(!clickThrough); miThrough.Checked = clickThrough; };
        var miPanel = new ToolStripMenuItem("打开控制台");
        miPanel.Click += delegate
        {
            try { System.Diagnostics.Process.Start(Path.Combine(Root, "app", "睦子米.exe")); } catch (Exception) { }
        };
        var miExit = new ToolStripMenuItem("退出桌宠");
        miExit.Click += delegate { SavePos(); tray.Visible = false; Application.Exit(); };

        menu.Items.Add(miShow);
        menu.Items.Add(miTop);
        menu.Items.Add(miThrough);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(miPanel);
        menu.Items.Add(miExit);
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { win.Visible = !win.Visible; };
    }

    static void SetClickThrough(bool on)
    {
        clickThrough = on;
        int ex = GetWindowLong(win.Handle, GWL_EXSTYLE);
        if (on) ex |= WS_EX_TRANSPARENT | WS_EX_LAYERED;
        else ex &= ~WS_EX_TRANSPARENT;
        SetWindowLong(win.Handle, GWL_EXSTYLE, ex);
    }

    static void LoadPos()
    {
        try
        {
            if (!File.Exists(cfgPath)) return;
            string s = File.ReadAllText(cfgPath, Encoding.UTF8);
            px = PickInt(s, "x"); py = PickInt(s, "y");
            if (s.IndexOf("\"clickThrough\":true") >= 0) clickThrough = true;
            if (s.IndexOf("\"topMost\":false") >= 0) topMost = false;
        }
        catch (Exception) { }
    }

    static void SavePos()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(cfgPath));
            string json = "{\r\n  \"x\": " + win.Left + ",\r\n  \"y\": " + win.Top + ",\r\n  \"w\": " + win.Width + ",\r\n  \"h\": " + win.Height + ",\r\n  \"clickThrough\": " + (clickThrough ? "true" : "false") + ",\r\n  \"topMost\": " + (topMost ? "true" : "false") + "\r\n}\r\n";
            File.WriteAllText(cfgPath, json, new UTF8Encoding(false));
        }
        catch (Exception) { }
    }
}
