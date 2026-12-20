// 睦子米 安装程序 · 六步向导
//  0 欢迎 → 1 安装位置 → 2 选模型 → 3 选世界观 → 4 安装中 → 5 完成
//  · 模型/世界观清单来自 installer-manifest.json（打包时生成），逐项显示用途与占用
//  · 只解压勾选的模型与知识包；未勾选的不会占空间
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

class Item
{
    public string id = "";
    public string label = "";
    public string desc = "";
    public double sizeMB = 0;
    public double vramMB = 0;
    public double sizeKB = 0;
    public bool packaged = true;
    public bool on = false;
    public List<string> files = new List<string>();
    public Dictionary<string, double> blobSizes = new Dictionary<string, double>();
    public CheckBox box = null;
}

static class Program
{
    const string Ver = "2.3.0";

    static string appDir;
    static string payload;
    static string voiceZipPath;
    static string modelsZip = "";
    static string manifestPath;
    static string installDir;
    static string dataDir;

    static Form f;
    static Panel host;
    static Panel[] pages;
    static Button btnBack, btnNext, btnCancel;
    static TextBox txtDir, txtData, txtLog;
    static TextBox txtDoctor;
    static TextBox txtMaster, txtAlias, txtRegion, txtOwnerQQ;
    static ComboBox cmbCountry, cmbTop, cmbCity, cmbDist;
    static Dictionary<string, Dictionary<string, List<string>>> regCn = null;
    static Dictionary<string, List<string>> regJp = null;
    static List<string> cnKeys = new List<string>();
    static List<string> jpKeys = new List<string>();
    static string personaName = "";
    static string personaAlias = "";
    static string personaQQ = "";
    static string regionCountry = "中国";
    static string regionCity = "";
    static CheckBox chkShortcut, chkAuto, chkReuse, chkLaunch;
    static Label lblStatus, lblModelTotal, lblWorldTotal;
    static ProgressBar bar;
    static int step = 0;
    static bool busy = false;

    static List<Item> models = new List<Item>();
    static List<Item> worlds = new List<Item>();
    static List<Item> components = new List<Item>();
    static List<string> coreFiles = new List<string>();
    static bool hasManifest = false;
    static int gpuTotalMB = 0;
    static string gpuName = "";

    static void DetectGpu()
    {
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo("nvidia-smi", "--query-gpu=name,memory.total --format=csv,noheader,nounits");
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            using (Process p = Process.Start(psi))
            {
                string outp = p.StandardOutput.ReadToEnd();
                p.WaitForExit(3000);
                string line = outp.Replace("\r", "").Split('\n')[0].Trim();
                string[] parts = line.Split(',');
                if (parts.Length >= 2)
                {
                    gpuName = parts[0].Trim();
                    int.TryParse(parts[1].Trim(), out gpuTotalMB);
                }
            }
        }
        catch (Exception) { }
    }

    static readonly Color Bg = Color.FromArgb(247, 248, 252);
    static readonly Color Card = Color.White;
    static readonly Color Ink = Color.FromArgb(27, 34, 48);
    static readonly Color Sub = Color.FromArgb(107, 115, 133);
    static readonly Color Accent = Color.FromArgb(107, 138, 253);

    [STAThread]
    static void Main()
    {
        appDir = AppDomain.CurrentDomain.BaseDirectory;
        payload = Path.Combine(appDir, "payload.zip");
        voiceZipPath = Path.Combine(appDir, "voice.zip");
        manifestPath = Path.Combine(appDir, "installer-manifest.json");

        // 静默更新模式：Installer.exe /update <安装目录>（或 /update /D=<目录>）
        //   · 只覆盖程序文件（knowledge / plugins / panel / tools / app / desktop-app / node_modules 与根目录脚本），
        //   · 不动 config.yaml、panel-data、memory、logs、models、素材库、tts 等用户数据
        string updDir = null; bool updMode = false;
        string[] cmdArgs = Environment.GetCommandLineArgs();
        for (int i = 1; i < cmdArgs.Length; i++)
        {
            string a = cmdArgs[i];
            if (a == "/update" || a == "-update" || a == "--update")
            {
                updMode = true;
                if (i + 1 < cmdArgs.Length && !cmdArgs[i + 1].StartsWith("/") && !cmdArgs[i + 1].StartsWith("-")) { updDir = cmdArgs[i + 1]; i++; }
            }
            else if (a.StartsWith("/D=")) updDir = a.Substring(3).Trim('"');
        }
        if (updMode)
        {
            if (string.IsNullOrEmpty(updDir)) updDir = Environment.GetEnvironmentVariable("MUTSUMI_DIR") ?? "";
            if (string.IsNullOrEmpty(updDir) || !File.Exists(payload))
            {
                try { File.AppendAllText(Path.Combine(appDir, "update-error.log"), DateTime.Now + " /update 缺少参数或 payload.zip\r\n", Encoding.UTF8); } catch (Exception) { }
                Environment.Exit(1); return;
            }
            Environment.Exit(RunUpdate(updDir)); return;
        }

        if (!File.Exists(payload))
        {
            MessageBox.Show("找不到 payload.zip，请把它和安装程序放在同一个目录。", "睦子米 安装程序",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        modelsZip = FindModelsZip();
        installDir = @"D:\睦子米";
        dataDir = @"M:\睦子米";

        Application.ThreadException += delegate(object s, System.Threading.ThreadExceptionEventArgs e)
        {
            try { File.AppendAllText(Path.Combine(appDir, "installer-error.log"), DateTime.Now + " 线程异常: " + e.Exception + "\r\n", Encoding.UTF8); } catch (Exception) { }
        };
        AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
        {
            try { File.AppendAllText(Path.Combine(appDir, "installer-error.log"), DateTime.Now + " 未处理: " + e.ExceptionObject + "\r\n", Encoding.UTF8); } catch (Exception) { }
        };
        DetectGpu();
        LoadManifest();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        BuildUi();
        Application.Run(f);
    }

    // ---------------- 静默更新模式 ----------------
    static bool IsUpdateEntry(string path)
    {
        string p = path.Replace('\\', '/');
        if (p.StartsWith("knowledge/") || p.StartsWith("plugins/") || p.StartsWith("panel/") || p.StartsWith("tools/") ||
            p.StartsWith("app/") || p.StartsWith("desktop-app/") || p.StartsWith("node_modules/") || p.StartsWith("若叶睦头像/")) return true;
        if (p.IndexOf('/') >= 0) return false;
        // 根目录文件：只覆盖程序脚本/文档，跳过用户配置与个人标识
        string low = p.ToLowerInvariant();
        if (low == "config.yaml" || low == "backend.txt" || low == "main-qq.txt" || low == "main-name.txt" ||
            low == "memory-path.txt" || low == "request-policy.json" || low == "安装信息.txt" || low == "package-lock.json") return false;
        string ext = Path.GetExtension(low);
        return ext == ".js" || ext == ".ps1" || ext == ".bat" || ext == ".json" || ext == ".md" || ext == ".txt" || ext == ".ico" || ext == ".jpg" || ext == ".yaml";
    }

    static int RunUpdate(string dir)
    {
        StringBuilder sb = new StringBuilder();
        string logPath = Path.Combine(dir, "logs", "update.log");
        try { Directory.CreateDirectory(Path.GetDirectoryName(logPath)); } catch (Exception) { }
        sb.AppendLine(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  开始更新：" + dir);
        int n = 0, fail = 0; long bytes = 0;
        try
        {
            using (ZipArchive zip = ZipFile.OpenRead(payload))
            {
                foreach (ZipArchiveEntry e in zip.Entries)
                {
                    if (string.IsNullOrEmpty(e.Name)) continue;
                    string path = e.FullName.Replace('\\', '/');
                    if (!IsUpdateEntry(path)) continue;
                    string dest = Path.Combine(dir, e.FullName.Replace('/', '\\'));
                    try
                    {
                        string d = Path.GetDirectoryName(dest);
                        if (!Directory.Exists(d)) Directory.CreateDirectory(d);
                        e.ExtractToFile(dest, true);
                        n++; bytes += e.Length;
                    }
                    catch (Exception ex) { fail++; sb.AppendLine("FAIL " + path + " : " + ex.Message); }
                }
            }
            sb.AppendLine("完成：写入 " + n + " 个文件 / " + FmtMB(bytes / 1048576.0) + "，失败 " + fail);
        }
        catch (Exception ex) { sb.AppendLine("ERROR " + ex.Message); fail++; }
        try { File.AppendAllText(logPath, sb.ToString(), Encoding.UTF8); } catch (Exception) { }
        return fail == 0 ? 0 : 2;
    }

    // ---------------- 清单 ----------------
    // 模型包（models.zip）与安装程序分开放：同目录、上级目录、或旁边的「本地模型」文件夹
    static string FindModelsZip()
    {
        try
        {
            string baseDir = appDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string parent = Path.GetDirectoryName(baseDir);
            string[] cands = new string[]
            {
                Path.Combine(appDir, "models.zip"),
                Path.Combine(appDir, "本地模型", "models.zip"),
                parent == null ? "" : Path.Combine(parent, "models.zip"),
                parent == null ? "" : Path.Combine(parent, "本地模型", "models.zip"),
                parent == null ? "" : Path.Combine(parent, "models", "models.zip"),
            };
            foreach (string c in cands)
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
        }
        catch (Exception) { }
        return "";
    }

    static void LoadManifest()
    {
        if (!File.Exists(manifestPath)) return;
        try
        {
            JavaScriptSerializer ser = new JavaScriptSerializer();
            Dictionary<string, object> root = ser.DeserializeObject(File.ReadAllText(manifestPath, Encoding.UTF8)) as Dictionary<string, object>;
            if (root == null) return;
            hasManifest = true;

            object[] core = root.ContainsKey("core") ? root["core"] as object[] : null;
            if (core != null) foreach (object o in core) coreFiles.Add(Convert.ToString(o));

            object[] ms = root.ContainsKey("models") ? root["models"] as object[] : null;
            if (ms != null)
            {
                foreach (object o in ms)
                {
                    Dictionary<string, object> d = o as Dictionary<string, object>;
                    if (d == null) continue;
                    Item it = new Item();
                    it.id = Str(d, "id");
                    it.label = Str(d, "label");
                    it.desc = Str(d, "purpose");
                    it.sizeMB = Num(d, "sizeMB");
                    it.vramMB = Num(d, "vramMB");
                    it.packaged = Bool(d, "packaged");
                    it.on = Bool(d, "defaultOn");
                    object[] bs = d.ContainsKey("blobs") ? d["blobs"] as object[] : null;
                    if (bs != null)
                    {
                        foreach (object bo in bs)
                        {
                            Dictionary<string, object> bd = bo as Dictionary<string, object>;
                            if (bd == null) continue;
                            string bn = Str(bd, "name");
                            if (bn.Length > 0) it.blobSizes[bn] = Num(bd, "mb");
                        }
                    }
                    models.Add(it);
                }
            }

            object[] ws = root.ContainsKey("worlds") ? root["worlds"] as object[] : null;
            if (ws != null)
            {
                foreach (object o in ws)
                {
                    Dictionary<string, object> d = o as Dictionary<string, object>;
                    if (d == null) continue;
                    Item it = new Item();
                    it.id = Str(d, "id");
                    it.label = Str(d, "label");
                    it.desc = Str(d, "desc");
                    it.sizeKB = Num(d, "sizeKB");
                    it.on = Bool(d, "defaultOn");
                    object[] fs = d.ContainsKey("files") ? d["files"] as object[] : null;
                    if (fs != null) foreach (object fo in fs) it.files.Add(Convert.ToString(fo));
                    worlds.Add(it);
                }
            }
            object[] cs = root.ContainsKey("components") ? root["components"] as object[] : null;
            if (cs != null)
            {
                foreach (object o in cs)
                {
                    Dictionary<string, object> d = o as Dictionary<string, object>;
                    if (d == null) continue;
                    Item it = new Item();
                    it.id = Str(d, "id");
                    it.label = Str(d, "label");
                    it.desc = Str(d, "desc");
                    it.sizeMB = Num(d, "sizeMB");
                    it.on = Bool(d, "defaultOn");
                    components.Add(it);
                }
            }
        }
        catch (Exception) { hasManifest = false; }
    }

    static string Str(Dictionary<string, object> d, string k)
    {
        object v;
        return (d != null && d.TryGetValue(k, out v) && v != null) ? Convert.ToString(v) : "";
    }
    static double Num(Dictionary<string, object> d, string k)
    {
        double r = 0;
        double.TryParse(Str(d, k), out r);
        return r;
    }
    static bool Bool(Dictionary<string, object> d, string k)
    {
        return Str(d, k).ToLower() == "true";
    }

    // ---------------- 界面 ----------------
    static void BuildUi()
    {
        f = new Form();
        f.Text = "睦子米 安装程序";
        f.Size = new Size(900, 700);
        f.MinimumSize = new Size(900, 700);
        f.StartPosition = FormStartPosition.CenterScreen;
        f.BackColor = Bg;
        f.Font = new Font("Microsoft YaHei UI", 9F);
        try { f.Icon = new Icon(Path.Combine(appDir, "睦.ico")); } catch (Exception) { }

        Panel head = new Panel();
        head.Dock = DockStyle.Top;
        head.Height = 92;
        head.BackColor = Card;
        head.Paint += delegate(object s, PaintEventArgs e)
        {
            e.Graphics.DrawLine(new Pen(Color.FromArgb(232, 235, 242)), 0, head.Height - 1, head.Width, head.Height - 1);
        };
        f.Controls.Add(head);

        PictureBox logo = new PictureBox();
        logo.Size = new Size(46, 46);
        logo.Location = new Point(26, 22);
        logo.SizeMode = PictureBoxSizeMode.Zoom;
        try { logo.Image = Image.FromFile(Path.Combine(appDir, "睦.ico")); } catch (Exception) { }
        head.Controls.Add(logo);

        Label t1 = new Label();
        t1.Text = "睦子米 · 控制台与机器人";
        t1.Font = new Font("Microsoft YaHei UI", 14F, FontStyle.Bold);
        t1.ForeColor = Ink;
        t1.AutoSize = true;
        t1.Location = new Point(86, 20);
        head.Controls.Add(t1);

        Label t2 = new Label();
        t2.Text = "版本 " + Ver + "   ·   本地模型 / API 双模式   ·   独立窗口控制台";
        t2.ForeColor = Sub;
        t2.AutoSize = true;
        t2.Location = new Point(88, 54);
        head.Controls.Add(t2);

        Panel foot = new Panel();
        foot.Dock = DockStyle.Bottom;
        foot.Height = 62;
        foot.BackColor = Card;
        f.Controls.Add(foot);

        btnCancel = MakeBtn(foot, "取消", f.Width - 330, 15, false);
        btnCancel.Click += delegate { if (!busy) f.Close(); };
        btnBack = MakeBtn(foot, "上一步", f.Width - 234, 15, false);
        btnBack.Enabled = false;
        btnBack.Click += delegate { if (!busy) Go(step - 1); };
        btnNext = MakeBtn(foot, "下一步", f.Width - 134, 15, true);
        btnNext.Click += delegate { OnNext(); };

        host = new Panel();
        host.Dock = DockStyle.Fill;
        host.BackColor = Bg;
        host.Padding = new Padding(26, 18, 26, 14);
        f.Controls.Add(host);
        f.Controls.SetChildIndex(host, 0);

        pages = new Panel[9];
        pages[0] = BuildWelcome();
        pages[1] = BuildOptions();
        pages[2] = BuildName();
        pages[3] = BuildRegion();
        pages[4] = BuildComponents();
        pages[5] = BuildModels();
        pages[6] = BuildWorlds();
        pages[7] = BuildProgress();
        pages[8] = BuildDone();
        foreach (Panel p in pages) { p.Visible = false; host.Controls.Add(p); }

        f.AcceptButton = btnNext;
        try { btnNext.Focus(); } catch (Exception) { }
        Go(0);
    }

    static Button MakeBtn(Panel parent, string text, int x, int y, bool primary)
    {
        Button b = new Button();
        b.Text = text;
        b.Size = new Size(92, 32);
        b.Location = new Point(x, y);
        b.FlatStyle = FlatStyle.Flat;
        b.FlatAppearance.BorderSize = primary ? 0 : 1;
        b.FlatAppearance.BorderColor = Color.FromArgb(214, 219, 230);
        b.BackColor = primary ? Accent : Card;
        b.ForeColor = primary ? Color.White : Ink;
        if (primary) b.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold);
        parent.Controls.Add(b);
        return b;
    }

    static Panel NewPage()
    {
        Panel p = new Panel();
        p.Dock = DockStyle.Fill;
        p.BackColor = Bg;
        return p;
    }

    static Label Lbl(string text, int x, int y, int w, float size, bool bold, Color color)
    {
        Label l = new Label();
        l.Text = text;
        l.Location = new Point(x, y);
        l.Width = w;
        l.AutoSize = false;
        l.Font = new Font("Microsoft YaHei UI", size, bold ? FontStyle.Bold : FontStyle.Regular);
        l.ForeColor = color;
        return l;
    }

    static string FmtMB(double mb)
    {
        if (mb >= 1024) return (mb / 1024.0).ToString("0.0") + " GB";
        return mb.ToString("0") + " MB";
    }

    // ---------------- 页 0：欢迎 ----------------
    static Panel BuildWelcome()
    {
        Panel p = NewPage();
        p.Controls.Add(Lbl("欢迎安装 睦子米", 0, 4, 700, 16F, true, Ink));
        p.Controls.Add(Lbl("这个向导会把控制台、机器人、模型和知识库装到你指定的目录。", 0, 42, 740, 9.5F, false, Sub));

        Panel box = new Panel();
        box.Location = new Point(0, 78);
        box.Size = new Size(760, 190);
        box.BackColor = Card;
        box.Paint += delegate(object s, PaintEventArgs e)
        {
            e.Graphics.DrawRectangle(new Pen(Color.FromArgb(228, 232, 240)), 0, 0, box.Width - 1, box.Height - 1);
        };
        p.Controls.Add(box);
        box.Controls.Add(Lbl("会安装什么", 18, 12, 400, 10F, true, Ink));
        box.Controls.Add(Lbl("· 控制台（独立窗口程序）+ 面板网页（手机也能开）", 18, 42, 700, 9F, false, Ink));
        box.Controls.Add(Lbl("· 机器人主体、插件、工具脚本", 18, 66, 700, 9F, false, Ink));
        box.Controls.Add(Lbl("· 本地模型（可选，下一步逐项选择，含用途与占用）", 18, 90, 700, 9F, false, Ink));
        box.Controls.Add(Lbl("· 世界观 / 知识库（可选，再下一步选择）", 18, 114, 700, 9F, false, Ink));
        box.Controls.Add(Lbl("· 桌面快捷方式、可选的开机自启", 18, 138, 700, 9F, false, Ink));

        p.Controls.Add(Lbl("安装前请关闭正在运行的睦子米（托盘图标右键退出），避免文件占用。", 0, 290, 740, 9F, false, Color.FromArgb(180, 83, 9)));
        return p;
    }

    // ---------------- 页 1：位置与选项 ----------------
    static Panel BuildOptions()
    {
        Panel p = NewPage();
        p.Controls.Add(Lbl("选择安装位置", 0, 2, 700, 12F, true, Ink));

        p.Controls.Add(Lbl("安装目录", 0, 40, 100, 9F, false, Sub));
        txtDir = new TextBox();
        txtDir.Text = installDir;
        txtDir.Location = new Point(96, 37);
        txtDir.Width = 560;
        p.Controls.Add(txtDir);
        Button browse = new Button();
        browse.Text = "浏览…";
        browse.Size = new Size(80, 26);
        browse.Location = new Point(664, 36);
        browse.FlatStyle = FlatStyle.Flat;
        browse.BackColor = Card;
        browse.Click += delegate
        {
            FolderBrowserDialog d = new FolderBrowserDialog();
            d.Description = "选择安装目录";
            if (d.ShowDialog() == DialogResult.OK) txtDir.Text = d.SelectedPath;
        };
        p.Controls.Add(browse);

        chkShortcut = new CheckBox();
        chkShortcut.Text = "创建桌面快捷方式「睦子米」";
        chkShortcut.Location = new Point(96, 78);
        chkShortcut.Width = 330;
        chkShortcut.Checked = true;
        chkShortcut.ForeColor = Ink;
        p.Controls.Add(chkShortcut);

        chkAuto = new CheckBox();
        chkAuto.Text = "开机自动启动控制台";
        chkAuto.Location = new Point(450, 78);
        chkAuto.Width = 260;
        chkAuto.ForeColor = Ink;
        p.Controls.Add(chkAuto);

        chkReuse = new CheckBox();
        chkReuse.Text = "复用已有的素材库 / 联网下载 目录（用目录链接，不复制文件）";
        chkReuse.Location = new Point(96, 112);
        chkReuse.Width = 640;
        chkReuse.Checked = true;
        chkReuse.ForeColor = Ink;
        p.Controls.Add(chkReuse);

        p.Controls.Add(Lbl("已有数据目录", 0, 150, 100, 9F, false, Sub));
        txtData = new TextBox();
        txtData.Text = dataDir;
        txtData.Location = new Point(96, 147);
        txtData.Width = 560;
        p.Controls.Add(txtData);
        p.Controls.Add(Lbl("例如原来装在 M:\\睦子米，就填 M:\\睦子米；只链接 素材库、联网下载 这两个大目录。", 96, 180, 660, 8.5F, false, Sub));
        p.Controls.Add(Lbl("注意：安装目录请用真实路径，不要用符号链接 / 目录链接（Ollama 读不到链接目录里的模型）。", 0, 214, 780, 8.5F, false, Color.FromArgb(180, 83, 9)));
        return p;
    }

    // ---------------- 页 2：称呼 ----------------
    static Panel BuildName()
    {
        Panel p = NewPage();
        p.Controls.Add(Lbl("她该怎么称呼你", 0, 2, 700, 12F, true, Ink));
        p.Controls.Add(Lbl("这个称呼会写进人设和配置：她叫你、以及判断群里谁是你，都靠它。必填，没有默认值。", 0, 38, 780, 9F, false, Sub));

        p.Controls.Add(Lbl("称呼", 0, 80, 90, 9F, false, Sub));
        txtMaster = new TextBox();
        txtMaster.Location = new Point(96, 77);
        txtMaster.Width = 260;
        p.Controls.Add(txtMaster);
        p.Controls.Add(Lbl("你希望她叫你什么就填什么，最多 8 个字", 120, 106, 500, 8.5F, false, Sub));

        p.Controls.Add(Lbl("别名", 0, 140, 90, 9F, false, Sub));
        txtAlias = new TextBox();
        txtAlias.Location = new Point(96, 137);
        txtAlias.Width = 360;
        p.Controls.Add(txtAlias);
        p.Controls.Add(Lbl("选填，多个用逗号分隔：别人用别的名字叫你时，她也能认出来。", 96, 166, 660, 8.5F, false, Sub));

        p.Controls.Add(Lbl("主人 QQ", 0, 196, 90, 9F, false, Sub));
        txtOwnerQQ = new TextBox();
        txtOwnerQQ.Location = new Point(96, 193);
        txtOwnerQQ.Width = 260;
        p.Controls.Add(txtOwnerQQ);
        p.Controls.Add(Lbl("选填：填了之后戳一戳和群聊身份判断能认出你；不填也可以装完在控制台「互动」页设。", 96, 222, 660, 8.5F, false, Sub));

        Label preview = Lbl("预览：她叫你「（还没填）」", 0, 262, 720, 10.5F, true, Ink);
        p.Controls.Add(preview);
        txtMaster.TextChanged += delegate
        {
            string v = txtMaster.Text.Trim();
            preview.Text = "预览：她叫你「" + (v.Length == 0 ? "（还没填）" : v) + "」";
        };
        return p;
    }

    // ---------------- 页 3：地区（三级联动） ----------------
    static string ZipText(string name)
    {
        try
        {
            using (ZipArchive z = ZipFile.OpenRead(payload))
            {
                foreach (ZipArchiveEntry e in z.Entries)
                {
                    if (e.FullName.Replace('\\', '/') == name)
                    {
                        using (StreamReader sr = new StreamReader(e.Open(), Encoding.UTF8)) return sr.ReadToEnd();
                    }
                }
            }
        }
        catch (Exception) { }
        return "";
    }

    static void LoadRegionData()
    {
        if (regCn != null) return;
        regCn = new Dictionary<string, Dictionary<string, List<string>>>();
        regJp = new Dictionary<string, List<string>>();
        JavaScriptSerializer ser = new JavaScriptSerializer();
        try
        {
            string cn = ZipText("knowledge/region-cn.json");
            if (cn.Length > 0)
            {
                Dictionary<string, object> root = ser.DeserializeObject(cn) as Dictionary<string, object>;
                object[] ps = (root != null && root.ContainsKey("provinces")) ? root["provinces"] as object[] : null;
                if (ps != null) foreach (object po in ps)
                {
                    Dictionary<string, object> pv = po as Dictionary<string, object>;
                    if (pv == null) continue;
                    Dictionary<string, List<string>> cities = new Dictionary<string, List<string>>();
                    object[] cs = pv.ContainsKey("c") ? pv["c"] as object[] : null;
                    if (cs != null) foreach (object co in cs)
                    {
                        Dictionary<string, object> cv = co as Dictionary<string, object>;
                        if (cv == null) continue;
                        List<string> ds = new List<string>();
                        object[] dw = cv.ContainsKey("d") ? cv["d"] as object[] : null;
                        if (dw != null) foreach (object d in dw) ds.Add(Convert.ToString(d));
                        cities[Str(cv, "n")] = ds;
                    }
                    regCn[Str(pv, "n")] = cities;
                    cnKeys.Add(Str(pv, "n"));
                }
            }
            string jp = ZipText("knowledge/region-jp.json");
            if (jp.Length > 0)
            {
                Dictionary<string, object> root = ser.DeserializeObject(jp) as Dictionary<string, object>;
                object[] ps = (root != null && root.ContainsKey("prefectures")) ? root["prefectures"] as object[] : null;
                if (ps != null) foreach (object po in ps)
                {
                    Dictionary<string, object> pv = po as Dictionary<string, object>;
                    if (pv == null) continue;
                    List<string> towns = new List<string>();
                    object[] cs = pv.ContainsKey("c") ? pv["c"] as object[] : null;
                    if (cs != null) foreach (object co in cs)
                    {
                        Dictionary<string, object> cv = co as Dictionary<string, object>;
                        if (cv == null) continue;
                        object[] dw = cv.ContainsKey("d") ? cv["d"] as object[] : null;
                        if (dw != null) foreach (object d in dw) towns.Add(Convert.ToString(d));
                    }
                    regJp[Str(pv, "n")] = towns;
                    jpKeys.Add(Str(pv, "n"));
                }
            }
        }
        catch (Exception ex) { Log("读取地区数据失败：" + ex.Message); }
    }

    static void FillCombo(ComboBox cb, IEnumerable<string> items)
    {
        cb.Items.Clear();
        foreach (string s in items) cb.Items.Add(s);
        if (cb.Items.Count > 0) cb.SelectedIndex = 0;
    }

    static void UpdateRegionText()
    {
        if (txtRegion == null) return;
        bool jp = cmbCountry.SelectedIndex == 1;
        string top = (cmbTop.SelectedItem as string) ?? "";
        string mid = (cmbCity.SelectedItem as string) ?? "";
        string dist = (cmbDist.SelectedItem as string) ?? "";
        if (jp)
        {
            txtRegion.Text = (top == dist || dist.Length == 0) ? top : top + dist;
        }
        else
        {
            string label = top;
            if (mid.Length > 0 && mid != top) label += mid;
            if (dist.Length > 0) label += dist;
            txtRegion.Text = label;
        }
    }

    static Panel BuildRegion()
    {
        Panel p = NewPage();
        p.Controls.Add(Lbl("默认天气地区", 0, 2, 700, 12F, true, Ink));
        p.Controls.Add(Lbl("群里问「明天天气」又没说城市时，用这里。中国到区县，日本到市区町村。", 0, 38, 780, 9F, false, Sub));

        p.Controls.Add(Lbl("国家", 0, 80, 90, 9F, false, Sub));
        cmbCountry = new ComboBox();
        cmbCountry.DropDownStyle = ComboBoxStyle.DropDownList;
        cmbCountry.Items.AddRange(new object[] { "中国", "睦子米的世界（日本）" });
        cmbCountry.Location = new Point(96, 77);
        cmbCountry.Width = 230;
        p.Controls.Add(cmbCountry);

        p.Controls.Add(Lbl("省 / 都道府县", 0, 120, 110, 9F, false, Sub));
        cmbTop = new ComboBox(); cmbTop.DropDownStyle = ComboBoxStyle.DropDownList;
        cmbTop.Location = new Point(96, 117); cmbTop.Width = 210; p.Controls.Add(cmbTop);

        p.Controls.Add(Lbl("市 / 区", 0, 158, 110, 9F, false, Sub));
        cmbCity = new ComboBox(); cmbCity.DropDownStyle = ComboBoxStyle.DropDownList;
        cmbCity.Location = new Point(96, 155); cmbCity.Width = 210; p.Controls.Add(cmbCity);

        p.Controls.Add(Lbl("区 / 市区町村", 0, 196, 110, 9F, false, Sub));
        cmbDist = new ComboBox(); cmbDist.DropDownStyle = ComboBoxStyle.DropDownList;
        cmbDist.Location = new Point(96, 193); cmbDist.Width = 320; p.Controls.Add(cmbDist);

        p.Controls.Add(Lbl("已选", 0, 238, 90, 9F, false, Sub));
        txtRegion = new TextBox();
        txtRegion.Location = new Point(96, 235); txtRegion.Width = 420; txtRegion.ReadOnly = true;
        p.Controls.Add(txtRegion);
        p.Controls.Add(Lbl("装完也能在控制台「天气」页随时改。", 96, 264, 660, 8.5F, false, Sub));

        LoadRegionData();
        if (cnKeys.Count > 0) FillCombo(cmbTop, cnKeys);
        else FillCombo(cmbTop, new string[] { "（清单里没有地区数据）" });
        cmbCountry.SelectedIndex = 0;

        cmbCountry.SelectedIndexChanged += delegate
        {
            bool jp = cmbCountry.SelectedIndex == 1;
            if (jp && jpKeys.Count > 0) FillCombo(cmbTop, jpKeys);
            else if (!jp && cnKeys.Count > 0) FillCombo(cmbTop, cnKeys);
            else FillCombo(cmbTop, new string[] { "（无数据）" });
            OnRegionTopChanged();
        };
        cmbTop.SelectedIndexChanged += delegate { OnRegionTopChanged(); };
        cmbCity.SelectedIndexChanged += delegate { OnRegionCityChanged(); };
        cmbDist.SelectedIndexChanged += delegate { UpdateRegionText(); };

        OnRegionTopChanged();
        return p;
    }

    static void OnRegionTopChanged()
    {
        // 不依赖 SelectedItem（事件触发时机上可能还没更新），直接按索引取键
        int ti = cmbTop.SelectedIndex;
        string t = "";
        if (cmbCountry.SelectedIndex == 1) { if (ti >= 0 && ti < jpKeys.Count) t = jpKeys[ti]; }
        else { if (ti >= 0 && ti < cnKeys.Count) t = cnKeys[ti]; }
        if (t.Length == 0) t = (cmbTop.SelectedItem as string) ?? "";
        cmbCity.Items.Clear();
        cmbDist.Items.Clear();
        if (cmbCountry.SelectedIndex == 1)
        {
            cmbCity.Items.Add(t);
            cmbCity.SelectedIndex = 0;
            // 用扫描而不用 TryGetValue：ComboBox 在事件里可能拿到临时字符串，逐项比更稳
            foreach (KeyValuePair<string, List<string>> kv in regJp)
            {
                if (kv.Key == t)
                {
                    foreach (string x in kv.Value) cmbDist.Items.Add(x);
                    break;
                }
            }
            if (cmbDist.Items.Count > 0) cmbDist.SelectedIndex = 0;
        }
        else
        {
            Dictionary<string, List<string>> cities;
            if (regCn != null && regCn.TryGetValue(t, out cities))
            {
                foreach (string c in cities.Keys) cmbCity.Items.Add(c);
                if (cmbCity.Items.Count > 0) cmbCity.SelectedIndex = 0;
            }
        }
        OnRegionCityChanged();
    }

    static void OnRegionCityChanged()
    {
        if (cmbCountry.SelectedIndex == 0)
        {
            cmbDist.Items.Clear();
            int ti = cmbTop.SelectedIndex;
            string t = "";
            if (ti >= 0 && ti < cnKeys.Count) t = cnKeys[ti];
            if (t.Length == 0) t = (cmbTop.SelectedItem as string) ?? "";
            string c = (cmbCity.SelectedItem as string) ?? "";
            Dictionary<string, List<string>> cities;
            List<string> ds;
            if (regCn != null && regCn.TryGetValue(t, out cities) && cities.TryGetValue(c, out ds))
                foreach (string d in ds) cmbDist.Items.Add(d);
            if (cmbDist.Items.Count > 0) cmbDist.SelectedIndex = 0;
        }
        UpdateRegionText();
    }

    // ---------------- 页 4：组件（素材库 / 音乐 / 语音 / 生图） ----------------
    static bool CompOn(string id)
    {
        foreach (Item c in components)
        {
            if (c.id == id) return c.box == null || c.box.Checked;
        }
        return true;   // 旧清单（无 components）时视为全选
    }

    static Panel BuildComponents()
    {
        Panel p = NewPage();
        p.Controls.Add(Lbl("要装哪些东西", 0, 2, 700, 12F, true, Ink));
        p.Controls.Add(Lbl("核心是必装的；其余取消勾选就不会解压，也不占空间。模型在第 5 步单独选。", 0, 38, 780, 9F, false, Sub));

        int y = 78;
        if (components.Count == 0)
        {
            p.Controls.Add(Lbl("（清单里没有组件信息，将全部安装）", 0, y, 700, 9F, false, Sub));
            return p;
        }

        foreach (Item c in components)
        {
            if (c.id.StartsWith("models-")) continue;   // 模型在模型页选
            bool must = (c.id == "core");

            Panel row = new Panel();
            row.Location = new Point(0, y);
            row.Size = new Size(800, 52);
            row.BackColor = Card;
            p.Controls.Add(row);

            CheckBox cb = new CheckBox();
            cb.Location = new Point(12, 6);
            cb.Width = 620;
            cb.Text = c.label + "    " + (c.sizeMB > 0 ? FmtMB(c.sizeMB) : "（未随包）");
            cb.Checked = must || c.on;
            cb.Enabled = !must;
            cb.ForeColor = Ink;
            cb.Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Bold);
            row.Controls.Add(cb);
            c.box = cb;

            Label d = new Label();
            d.Text = (must ? "必装 · " : "") + c.desc;
            d.Location = new Point(32, 28);
            d.Width = 750;
            d.ForeColor = Sub;
            d.Font = new Font("Microsoft YaHei UI", 8.5F);
            row.Controls.Add(d);

            if (must) cb.Checked = true;
            y += 58;
        }

        p.Controls.Add(Lbl("注：取消「语音包」后，TTS / ASR 不会启动，控制台会提示「语音包未安装」。", 0, y + 6, 780, 8.5F, false, Sub));
        return p;
    }

    // ---------------- 页 5：模型 ----------------
    static Panel BuildModels()
    {
        Panel p = NewPage();

        Panel titleBar = new Panel();
        titleBar.Dock = DockStyle.Top;
        titleBar.Height = 56;
        titleBar.BackColor = Bg;
        titleBar.Controls.Add(Lbl("选择要安装的本地模型", 0, 0, 700, 12F, true, Ink));
        titleBar.Controls.Add(Lbl("不勾的不会解压，省空间；之后想加，重跑安装程序即可。", 0, 30, 800, 9F, false, Sub));
        p.Controls.Add(titleBar);

        Panel footer = new Panel();
        footer.Dock = DockStyle.Bottom;
        footer.Height = 92;
        footer.BackColor = Bg;
        lblModelTotal = new Label();
        lblModelTotal.Dock = DockStyle.Fill;
        lblModelTotal.Font = new Font("Microsoft YaHei UI", 8.5F);
        lblModelTotal.ForeColor = Ink;
        footer.Controls.Add(lblModelTotal);
        p.Controls.Add(footer);

        Panel list = new Panel();
        list.Dock = DockStyle.Fill;
        list.AutoScroll = true;
        list.BackColor = Card;
        list.Padding = new Padding(1);
        list.Paint += delegate(object s, PaintEventArgs e)
        {
            e.Graphics.DrawRectangle(new Pen(Color.FromArgb(228, 232, 240)), 0, 0, list.Width - 1, list.Height - 1);
        };
        p.Controls.Add(list);
        p.Controls.SetChildIndex(list, 0);   // Fill 最后停靠

        int y = 4;
        if (models.Count == 0)
        {
            list.Controls.Add(Lbl("安装包里没有模型清单（payload 里缺少 installer-manifest.json）。", 14, 14, 740, 9F, false, Sub));
        }
        foreach (Item m in models)
        {
            Panel row = new Panel();
            row.Location = new Point(2, y);
            row.Size = new Size(760, 56);
            row.BackColor = Card;
            list.Controls.Add(row);

            CheckBox cb = new CheckBox();
            cb.Location = new Point(12, 18);
            cb.Size = new Size(20, 20);
            cb.Checked = m.on;
            cb.Enabled = true;
            cb.ForeColor = Ink;
            cb.CheckedChanged += delegate { UpdateTotals(); };
            row.Controls.Add(cb);
            m.box = cb;

            Label name = Lbl(m.label + (m.packaged ? "" : "    （本包未包含）"), 42, 6, 380, 9.5F, true, m.packaged ? Ink : Color.FromArgb(150, 155, 165));
            name.AutoSize = true;
            row.Controls.Add(name);

            Label desc = Lbl(m.desc, 42, 30, 470, 8.5F, false, Sub);
            row.Controls.Add(desc);

            Label size = Lbl(FmtMB(m.sizeMB), 0, 16, 100, 8.5F, true, m.packaged ? Ink : Color.FromArgb(150, 155, 165));
            size.AutoSize = true;
            size.Location = new Point(590 - size.PreferredWidth, 18);
            row.Controls.Add(size);

            Label vram = Lbl(m.vramMB > 0 ? ("显存 " + FmtMB(m.vramMB)) : "", 0, 18, 120, 8.5F, false, Sub);
            vram.AutoSize = true;
            vram.Location = new Point(742 - vram.PreferredWidth, 18);
            row.Controls.Add(vram);

            y += 56;
        }

        UpdateTotals();
        return p;
    }

    static Panel BuildWorlds()
    {
        Panel p = NewPage();

        Panel titleBar = new Panel();
        titleBar.Dock = DockStyle.Top;
        titleBar.Height = 56;
        titleBar.BackColor = Bg;
        titleBar.Controls.Add(Lbl("选择要安装的世界观 / 知识库", 0, 0, 700, 12F, true, Ink));
        titleBar.Controls.Add(Lbl("知识库决定她「懂」哪些作品与角色；人设核心（core.md）始终安装。", 0, 30, 800, 9F, false, Sub));
        p.Controls.Add(titleBar);

        Panel footer = new Panel();
        footer.Dock = DockStyle.Bottom;
        footer.Height = 70;
        footer.BackColor = Bg;
        lblWorldTotal = new Label();
        lblWorldTotal.Dock = DockStyle.Fill;
        lblWorldTotal.Font = new Font("Microsoft YaHei UI", 8.5F);
        lblWorldTotal.ForeColor = Ink;
        footer.Controls.Add(lblWorldTotal);
        p.Controls.Add(footer);

        Panel list = new Panel();
        list.Dock = DockStyle.Fill;
        list.AutoScroll = true;
        list.BackColor = Card;
        list.Padding = new Padding(1);
        list.Paint += delegate(object s, PaintEventArgs e)
        {
            e.Graphics.DrawRectangle(new Pen(Color.FromArgb(228, 232, 240)), 0, 0, list.Width - 1, list.Height - 1);
        };
        p.Controls.Add(list);
        p.Controls.SetChildIndex(list, 0);

        int y = 4;
        if (worlds.Count == 0)
        {
            list.Controls.Add(Lbl("没有世界观清单（installer-manifest.json 缺失）。", 14, 14, 740, 9F, false, Sub));
        }
        foreach (Item w in worlds)
        {
            Panel row = new Panel();
            row.Location = new Point(2, y);
            row.Size = new Size(760, 48);
            row.BackColor = Card;
            list.Controls.Add(row);

            CheckBox cb = new CheckBox();
            cb.Location = new Point(12, 14);
            cb.Size = new Size(20, 20);
            cb.Checked = w.on;
            cb.ForeColor = Ink;
            cb.CheckedChanged += delegate { UpdateTotals(); };
            row.Controls.Add(cb);
            w.box = cb;

            Label nm = Lbl(w.label, 42, 4, 380, 9.5F, true, Ink);
            nm.AutoSize = true;
            row.Controls.Add(nm);

            row.Controls.Add(Lbl(w.desc, 42, 26, 540, 8.5F, false, Sub));

            Label size = Lbl(w.sizeKB >= 1 ? (w.sizeKB.ToString("0.0") + " KB") : "<1 KB", 0, 14, 90, 8.5F, false, Sub);
            size.AutoSize = true;
            size.Location = new Point(742 - size.PreferredWidth, 14);
            row.Controls.Add(size);

            y += 48;
        }

        UpdateTotals();
        return p;
    }
    static void UpdateTotals()
    {
        if (lblModelTotal != null)
        {
            Dictionary<string, double> uniq = new Dictionary<string, double>();
            int picked = 0;
            foreach (Item m in models)
            {
                if (m.box == null || !m.box.Checked) continue;
                picked++;
                foreach (KeyValuePair<string, double> kv in m.blobSizes) uniq[kv.Key] = kv.Value;
            }
            double sum = 0;
            foreach (double v in uniq.Values) sum += v;
            string free = "";
            try
            {
                string root = Path.GetPathRoot(txtDir != null && txtDir.Text.Trim().Length > 0 ? txtDir.Text.Trim() : installDir);
                DriveInfo di = new DriveInfo(root);
                free = "，目标盘可用 " + FmtMB(di.AvailableFreeSpace / 1024.0 / 1024.0);
            }
            catch (Exception) { }
            double maxVram = 0;
            string maxName = "";
            foreach (Item m in models)
            {
                if (m.box == null || !m.box.Checked) continue;
                if (m.vramMB > maxVram) { maxVram = m.vramMB; maxName = m.label; }
            }
            string gpuLine;
            if (gpuTotalMB > 0)
            {
                gpuLine = "显卡 " + gpuName + " · " + (gpuTotalMB / 1024.0).ToString("0.0") + " GB 显存";
                if (maxVram > gpuTotalMB)
                    gpuLine += "；⚠ " + maxName + " 要 " + (maxVram / 1024.0).ToString("0.0") + " GB，超过显存，可能跑不动";
                else if (maxVram > 0)
                    gpuLine += "；单模型峰值 " + (maxVram / 1024.0).ToString("0.0") + " GB（" + maxName + "）";
            }
            else gpuLine = "没检测到 NVIDIA 显卡（nvidia-smi 不可用）";

            string pickWarn = string.IsNullOrEmpty(modelsZip) ? "⚠ 未找到 models.zip：本次只能装程序，模型会跳过。\r\n" : "";
            string line1 = (picked == 0)
                ? "未选择模型：装完后需要用 API 服务，或之后补装"
                : ("已选 " + picked + " 个模型，约 " + FmtMB(sum) + "（共用底模已去重）" + free);
            line1 = pickWarn + line1;
            string line2 = gpuLine;
            string line3 = "对话模型同一时间只驻留一个，切换时自动卸载；识图 / 记忆模型很小，可和小模型共存";
            lblModelTotal.Text = line1 + "\r\n" + line2 + "\r\n" + line3;
        }
        if (lblWorldTotal != null)
        {
            int n = 0;
            double kb = 10.7;
            foreach (Item w in worlds)
            {
                if (w.box == null || !w.box.Checked) continue;
                n++;
                kb += w.sizeKB;
            }
            lblWorldTotal.Text = "已选 " + n + " 个知识包，约 " + kb.ToString("0") + " KB（含人设核心 core.md）";
        }
    }

    static bool unchecked_any()
    {
        foreach (Item m in models) if (m.box != null && m.box.Checked) return false;
        return true;
    }

    // ---------------- 页 4：进度 ----------------
    static Panel BuildProgress()
    {
        Panel p = NewPage();
        p.Controls.Add(Lbl("正在安装…", 0, 2, 400, 12F, true, Ink));
        lblStatus = Lbl("准备中", 0, 38, 740, 9F, false, Sub);
        p.Controls.Add(lblStatus);

        bar = new ProgressBar();
        bar.Location = new Point(0, 64);
        bar.Size = new Size(800, 14);
        bar.Style = ProgressBarStyle.Continuous;
        bar.Maximum = 100;
        p.Controls.Add(bar);

        txtLog = new TextBox();
        txtLog.Multiline = true;
        txtLog.ReadOnly = true;
        txtLog.ScrollBars = ScrollBars.Vertical;
        txtLog.Location = new Point(0, 92);
        txtLog.Size = new Size(800, 380);
        txtLog.BackColor = Color.FromArgb(252, 253, 255);
        txtLog.BorderStyle = BorderStyle.FixedSingle;
        txtLog.Font = new Font("Consolas", 8.5F);
        p.Controls.Add(txtLog);
        return p;
    }

    // ---------------- 页 5：完成 ----------------
    static Panel BuildDone()
    {
        Panel p = NewPage();
        p.Controls.Add(Lbl("安装完成", 0, 4, 400, 16F, true, Color.FromArgb(22, 163, 74)));
        p.Controls.Add(Lbl("睦子米已经装好了，可以从桌面快捷方式启动睦子米（原生桌面端）。", 0, 46, 740, 9.5F, false, Ink));
        p.Controls.Add(Lbl("第一次打开控制台需要输入口令（见安装目录 panel-data\\panel-password.txt）。", 0, 74, 740, 9F, false, Sub));
        p.Controls.Add(Lbl("NapCat 首次登录要在控制台「QQ 连接」页扫码。", 0, 98, 740, 9F, false, Sub));
        p.Controls.Add(Lbl("如果装了本地模型，需要重启 Ollama 才会看到它们（安装器已写 OLLAMA_MODELS）。", 0, 122, 740, 9F, false, Sub));
        p.Controls.Add(Lbl("注意：不要把这个目录做成符号链接 / 目录链接，否则 Ollama 会读不到模型。", 0, 146, 740, 9F, false, Color.FromArgb(180, 83, 9)));

        p.Controls.Add(Lbl("自检（doctor）", 0, 176, 300, 9F, true, Ink));
        txtDoctor = new TextBox();
        txtDoctor.Multiline = true;
        txtDoctor.ReadOnly = true;
        txtDoctor.ScrollBars = ScrollBars.Vertical;
        txtDoctor.Location = new Point(0, 200);
        txtDoctor.Size = new Size(700, 150);
        txtDoctor.BackColor = Color.FromArgb(252, 253, 255);
        txtDoctor.BorderStyle = BorderStyle.FixedSingle;
        txtDoctor.Font = new Font("Consolas", 8.5F);
        txtDoctor.Text = "安装完成后这里会显示自检结果…";
        p.Controls.Add(txtDoctor);

        Button openDir = MakeBtn(p, "打开安装目录", 0, 360, false);
        openDir.Width = 130;
        openDir.Click += delegate { try { Process.Start("explorer.exe", installDir); } catch (Exception) { } };
        Button openPanel = MakeBtn(p, "打开控制台", 140, 360, false);
        openPanel.Width = 120;
        openPanel.Click += delegate { try { Process.Start(LauncherExe(installDir)); } catch (Exception) { } };

        chkLaunch = new CheckBox();
        chkLaunch.Text = "立即打开控制台";
        chkLaunch.Location = new Point(0, 400);
        chkLaunch.Width = 300;
        chkLaunch.Checked = true;
        chkLaunch.ForeColor = Ink;
        p.Controls.Add(chkLaunch);
        return p;
    }

    // 跑一次自检（用 NapCat 自带的 node），结果填到完成页
    static void RunDoctor()
    {
        try
        {
            string node = Path.Combine(installDir, "NapCat", "node.exe");
            string js = Path.Combine(installDir, "tools", "doctor.js");
            if (!File.Exists(node) || !File.Exists(js)) { txtDoctor.Text = "（没有找到 NapCat\\node.exe 或 tools\\doctor.js，跳过自检）"; return; }

            ProcessStartInfo psi = new ProcessStartInfo(node, "\"" + js + "\" --offline");
            psi.WorkingDirectory = installDir;
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.CreateNoWindow = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            using (Process pr = Process.Start(psi))
            {
                string o = pr.StandardOutput.ReadToEnd();
                try { pr.WaitForExit(20000); } catch (Exception) { }
                string s = o.Trim();
                if (s.Length == 0) s = "（自检没有输出）";
                txtDoctor.Text = s;
            }
        }
        catch (Exception ex) { txtDoctor.Text = "自检没跑起来：" + ex.Message; }
    }

    // ---------------- 流程 ----------------
    static void Go(int n)
    {
        if (n < 0 || n > 8) return;
        step = n;
        for (int i = 0; i < pages.Length; i++) pages[i].Visible = (i == n);
        btnBack.Enabled = (n >= 1 && n <= 6);
        btnCancel.Visible = (n < 8);
        btnNext.Text = n == 6 ? "开始安装" : (n == 8 ? "完成" : "下一步");
        btnNext.Enabled = (n != 7);
        if (n == 7) { btnBack.Enabled = false; btnCancel.Visible = false; }
        f.AcceptButton = btnNext;
        try { btnNext.Focus(); } catch (Exception) { }
    }

    static void OnNext()
    {
        if (busy) return;
        if (step == 0) { Go(1); return; }

        if (step == 1)
        {
            string dir = txtDir.Text.Trim();
            if (dir.Length == 0) { MessageBox.Show("请填写安装目录。"); return; }
            try { Path.GetFullPath(dir); } catch (Exception) { MessageBox.Show("目录路径不合法。"); return; }
            if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length > 0)
            {
                if (MessageBox.Show("目录不是空的，继续会在里面覆盖同名文件。继续吗？", "睦子米 安装程序",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
            }
            installDir = dir;
            dataDir = txtData.Text.Trim();
            try { UpdateTotals(); } catch (Exception) { }   // 用新目录刷新可用空间
            Go(2);
            return;
        }

        if (step == 2)
        {
            string nm = txtMaster.Text.Trim();
            if (nm.Length == 0)
            {
                MessageBox.Show("请填写她该怎么称呼你（必填，没有默认值）。", "睦子米 安装程序",
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
                try { txtMaster.Focus(); } catch (Exception) { }
                return;
            }
            if (nm.Length > 8) { MessageBox.Show("称呼最多 8 个字。"); return; }
            string qq = txtOwnerQQ.Text.Trim();
            if (qq.Length > 0 && !System.Text.RegularExpressions.Regex.IsMatch(qq, @"^\d{5,12}$"))
            {
                MessageBox.Show("主人 QQ 要 5~12 位数字（也可以留空）。");
                try { txtOwnerQQ.Focus(); } catch (Exception) { }
                return;
            }
            personaName = nm;
            personaAlias = txtAlias.Text.Trim();
            personaQQ = qq;
            Go(3);
            return;
        }

        if (step == 3)
        {
            regionCountry = cmbCountry.SelectedIndex == 1 ? "日本" : "中国";
            regionCity = txtRegion.Text.Trim();
            Go(4);
            return;
        }

        if (step == 4) { Go(5); return; }

        if (step == 5) { Go(6); return; }

        if (step == 6)
        {
            // 空间检查
            try
            {
                double need = 0;
                Dictionary<string, double> uniq = new Dictionary<string, double>();
                foreach (Item m in models) if (m.box != null && m.box.Checked) foreach (KeyValuePair<string, double> kv in m.blobSizes) uniq[kv.Key] = kv.Value;
                foreach (double v in uniq.Values) need += v;
                // 组件体积（素材库 / 音乐 / 语音 / 桌宠…）—— 以前漏算，会装到一半满盘
                foreach (Item c in components)
                {
                    if (c.id != null && c.id.StartsWith("models")) continue;   // 模型已按 blob 去重算过
                    if (c.on) need += c.sizeMB;
                }
                need += 80;   // 程序本体
                DriveInfo di = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(installDir)));
                // 压缩包本身也占盘；只在同一个分区时才计入
                try
                {
                    string rootTarget = Path.GetPathRoot(Path.GetFullPath(di.Name));
                    if (string.Equals(Path.GetPathRoot(Path.GetFullPath(payload)), rootTarget, StringComparison.OrdinalIgnoreCase))
                        need += new FileInfo(payload).Length / 1024.0 / 1024.0;
                    if (CompOn("voice") && File.Exists(voiceZipPath) &&
                        string.Equals(Path.GetPathRoot(Path.GetFullPath(voiceZipPath)), rootTarget, StringComparison.OrdinalIgnoreCase))
                        need += new FileInfo(voiceZipPath).Length / 1024.0 / 1024.0;
                    if (!string.IsNullOrEmpty(modelsZip) && File.Exists(modelsZip) &&
                        string.Equals(Path.GetPathRoot(Path.GetFullPath(modelsZip)), rootTarget, StringComparison.OrdinalIgnoreCase))
                        need += new FileInfo(modelsZip).Length / 1024.0 / 1024.0;
                }
                catch (Exception) { }
                if (di.AvailableFreeSpace / 1024.0 / 1024.0 < need * 1.05)
                {
                    DialogResult dr = MessageBox.Show("目标盘空间可能不够：需要约 " + FmtMB(need) + "（已含压缩包本身），可用 " + FmtMB(di.AvailableFreeSpace / 1024.0 / 1024.0) + "。\r\n\r\n仍然继续安装？（空间不足会中途失败）",
                        "睦子米 安装程序", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
                    if (dr != DialogResult.Yes) { Go(1); return; }
                }
            }
            catch (Exception) { }

            Go(7);
            busy = true;
            Thread t = new Thread(Install);
            t.IsBackground = true;
            t.Start();
            return;
        }

        if (step == 8)
        {
            if (chkLaunch != null && chkLaunch.Checked)
            {
                string exe = LauncherExe(installDir);
                try { if (File.Exists(exe)) Process.Start(exe); } catch (Exception) { }
            }
            f.Close();
        }
    }

    // ---------------- 安装 ----------------
    static void Log(string s)
    {
        if (f == null || f.IsDisposed) return;
        try { f.BeginInvoke((MethodInvoker)delegate { txtLog.AppendText(s + "\r\n"); }); }
        catch (Exception) { }
    }

    static void Status(string s, int pct)
    {
        try
        {
            f.BeginInvoke((MethodInvoker)delegate
            {
                lblStatus.Text = s;
                if (pct >= 0) bar.Value = Math.Max(0, Math.Min(100, pct));
            });
        }
        catch (Exception) { }
    }

    static void Install()
    {
        DateTime t0 = DateTime.Now;
        try
        {
            Status("创建目录…", 2);
            Directory.CreateDirectory(installDir);
            Log("安装目录：" + installDir);

            // 选中集合
            HashSet<string> wantBlobs = new HashSet<string>();
            List<string> pickedModels = new List<string>();
            foreach (Item m in models)
            {
                if (m.box == null || !m.box.Checked) continue;
                pickedModels.Add(m.label);
                foreach (string bn in m.blobSizes.Keys) wantBlobs.Add("models/blobs/" + bn);
            }
            HashSet<string> wantKnow = new HashSet<string>(coreFiles);
            List<string> pickedWorlds = new List<string>();
            foreach (Item w in worlds)
            {
                if (w.box == null || !w.box.Checked) continue;
                pickedWorlds.Add(w.label);
                foreach (string fp in w.files) wantKnow.Add(fp);
            }
            Log("已选模型：" + (pickedModels.Count > 0 ? string.Join("、", pickedModels.ToArray()) : "（无）"));
            Log("已选世界观：" + (pickedWorlds.Count > 0 ? string.Join("、", pickedWorlds.ToArray()) : "（无）"));


            using (ZipArchive zip = ZipFile.OpenRead(payload))
            {
                // 先记下包里到底有哪些条目，便于提示「选中的模型未随包」
                HashSet<string> zipPaths = new HashSet<string>();
                foreach (ZipArchiveEntry ze in zip.Entries) zipPaths.Add(ze.FullName.Replace('\\', '/'));
                bool haveModelPack = !string.IsNullOrEmpty(modelsZip) && File.Exists(modelsZip);
                Log(haveModelPack ? ("模型包：" + modelsZip) : "⚠ 没找到 models.zip，勾选的模型会装不上");
                foreach (Item mm in models)
                {
                    if (mm.box == null || !mm.box.Checked) continue;
                    bool present = false;
                    foreach (string bn in mm.blobSizes.Keys) { if (zipPaths.Contains("models/blobs/" + bn)) { present = true; break; } }
                    if (!present && !haveModelPack) Log("⚠ " + mm.label + "：没有找到它的权重文件（既不在 payload 也不在 models.zip），本次跳过");
                }

                int total = zip.Entries.Count, i = 0, done = 0, skipped = 0;
                long bytes = 0;
                foreach (ZipArchiveEntry e in zip.Entries)
                {
                    i++;
                    if (string.IsNullOrEmpty(e.Name)) continue;
                    string path = e.FullName.Replace('\\', '/');

                    // 组件级过滤（素材库 / 音乐 / 语音 / 生图）
                    if (path.StartsWith("素材库/音乐/")) { if (!CompOn("music")) { skipped++; continue; } }
                    else if (path.StartsWith("素材库/")) { if (!CompOn("photos")) { skipped++; continue; } }
                    else if (path.StartsWith("tts/") || path.StartsWith("asr/")) { if (!CompOn("voice")) { skipped++; continue; } }
                    else if (path.StartsWith("pet-electron/") || path.StartsWith("panel/pet/model/")) { if (!CompOn("pet")) { skipped++; continue; } }

                    // 过滤：模型 blob / 知识文件按勾选解压
                    if (path.StartsWith("models/blobs/") && !wantBlobs.Contains(path)) { skipped++; continue; }
                    if (path.StartsWith("knowledge/") && path.EndsWith(".md") && wantKnow.Count > 0 && !wantKnow.Contains(path)) { skipped++; continue; }

                    string dest = Path.Combine(installDir, e.FullName.Replace('/', '\\'));
                    string dir = Path.GetDirectoryName(dest);
                    if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                    e.ExtractToFile(dest, true);
                    bytes += e.Length;
                    done++;
                    if (i % 10 == 0 || i == total) Status("解压 " + i + " / " + total + "（已写入 " + FmtMB(bytes / 1024.0 / 1024.0) + "）", 5 + (int)(i * 72.0 / total));
                }
                Log("解压完成：写入 " + done + " 个文件 / " + FmtMB(bytes / 1024.0 / 1024.0) + "，按选择跳过 " + skipped + " 个。");
            }

            // ---- 语音包（单独的 voice.zip，可选）----
            if (CompOn("voice"))
            {
                if (File.Exists(voiceZipPath))
                {
                    try
                    {
                        using (ZipArchive vz = ZipFile.OpenRead(voiceZipPath))
                        {
                            int vt = vz.Entries.Count, vi = 0, vdone = 0; long vbytes = 0;
                            foreach (ZipArchiveEntry e in vz.Entries)
                            {
                                vi++;
                                if (string.IsNullOrEmpty(e.Name)) continue;
                                string vp = e.FullName.Replace('\\', '/');
                                if (!(vp.StartsWith("tts/") || vp.StartsWith("asr/"))) continue;
                                string vdest = Path.Combine(installDir, e.FullName.Replace('/', '\\'));
                                string vdir = Path.GetDirectoryName(vdest);
                                if (!Directory.Exists(vdir)) Directory.CreateDirectory(vdir);
                                e.ExtractToFile(vdest, true);
                                vbytes += e.Length; vdone++;
                                if (vi % 10 == 0 || vi == vt) Status("解压语音包 " + vi + " / " + vt + "（已写入 " + FmtMB(vbytes / 1024.0 / 1024.0) + "）", 75 + (int)(vi * 8.0 / Math.Max(1, vt)));
                            }
                            Log("语音包解压完成：写入 " + vdone + " 个文件 / " + FmtMB(vbytes / 1024.0 / 1024.0));
                        }
                    }
                    catch (Exception vex) { Log("⚠ 语音包解压失败：" + vex.Message); }
                }
                else Log("⚠ 没找到 voice.zip：语音包（TTS/ASR）本次跳过，可稍后补装");
            }

            // ---- 模型包（与安装程序分开的 models.zip）----
            if (pickedModels.Count > 0)
            {
                if (!string.IsNullOrEmpty(modelsZip) && File.Exists(modelsZip))
                {
                    Status("写入模型（单独模型包）…", 78);
                    try
                    {
                        using (ZipArchive mz = ZipFile.OpenRead(modelsZip))
                        {
                            int total2 = mz.Entries.Count, j = 0, done2 = 0;
                            long bytes2 = 0;
                            foreach (ZipArchiveEntry e in mz.Entries)
                            {
                                j++;
                                if (string.IsNullOrEmpty(e.Name)) continue;
                                string p2 = e.FullName.Replace('\\', '/');
                                bool want;
                                if (p2.StartsWith("models/blobs/")) want = wantBlobs.Contains(p2);
                                else if (p2.StartsWith("models/manifests") || p2.StartsWith("models/metadata")) want = true;
                                else want = false;
                                if (!want) continue;
                                string dest2 = Path.Combine(installDir, e.FullName.Replace('/', '\\'));
                                string dir2 = Path.GetDirectoryName(dest2);
                                if (!Directory.Exists(dir2)) Directory.CreateDirectory(dir2);
                                e.ExtractToFile(dest2, true);
                                bytes2 += e.Length; done2++;
                                if (j % 2 == 0 || j == total2) Status("写入模型 " + j + " / " + total2 + "（" + FmtMB(bytes2 / 1024.0 / 1024.0) + "）", 78 + (int)(j * 7.0 / Math.Max(1, total2)));
                            }
                            Log("模型写入：" + done2 + " 个文件 / " + FmtMB(bytes2 / 1024.0 / 1024.0));
                        }
                    }
                    catch (Exception ex) { Log("✘ 模型包解压失败：" + ex.Message + "（可稍后把 models.zip 解压到安装目录的 models\\ 下）"); }
                }
                else
                {
                    Log("⚠ 未找到 models.zip：本次只装程序。补装：把 models.zip 放到安装目录上级的「本地模型」文件夹后重跑安装器，或手动解压到 models\\");
                }
            }

            Status("写入称呼与地区…", 87);
            ApplyPersonaAndRegion();

            Status("准备数据目录…", 89);
            foreach (string d in new string[] { "memory", "memory\\users", "panel-data", "logs" })
            {
                string p = Path.Combine(installDir, d);
                if (!Directory.Exists(p)) Directory.CreateDirectory(p);
            }

            if (chkReuse != null && chkReuse.Checked && dataDir.Length > 0)
            {
                Status("链接现有素材目录…", 84);
                foreach (string name in new string[] { "素材库", "联网下载" })
                {
                    string src2 = Path.Combine(dataDir, name);
                    string dst = Path.Combine(installDir, name);
                    if (!Directory.Exists(src2)) { Log("跳过（源不存在）：" + name); continue; }
                    if (Directory.Exists(dst)) { Log("跳过（目标已存在）：" + name); continue; }
                    Junction(dst, src2);
                    Log("已链接 " + name + " → " + src2);
                }
            }

            if (pickedModels.Count > 0)
            {
                try
                {
                    string md = Path.Combine(installDir, "models");
                    Environment.SetEnvironmentVariable("OLLAMA_MODELS", md, EnvironmentVariableTarget.User);
                    Log("已设置 OLLAMA_MODELS = " + md + "（重启 Ollama 生效）");
                }
                catch (Exception ex) { Log("设置 OLLAMA_MODELS 失败：" + ex.Message); }
            }

            Status("创建快捷方式…", 92);
            if (chkShortcut != null && chkShortcut.Checked)
            {
                try
                {
                    string exe = LauncherExe(installDir);
                    string lnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "睦子米.lnk");
                    MakeShortcut(lnk, exe, Path.Combine(installDir, "睦.ico"));
                    Log("桌面快捷方式已创建。");
                }
                catch (Exception ex) { Log("快捷方式创建失败：" + ex.Message); }
            }

            if (chkAuto != null && chkAuto.Checked)
            {
                try
                {
                    string exe = LauncherExe(installDir);
                    using (RegistryKey k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                    {
                        if (k != null) k.SetValue("MutsumiPanel", "\"" + exe + "\"");
                    }
                    Log("已设置开机自启。");
                }
                catch (Exception ex) { Log("设置自启失败：" + ex.Message); }
            }

            try
            {
                string info = "睦子米 " + Ver + "\r\n安装时间：" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") +
                    "\r\n安装目录：" + installDir +
                    "\r\n称呼：" + (personaName.Length > 0 ? personaName : "（未填）") +
                    "\r\n默认地区：" + regionCountry + " / " + (regionCity.Length > 0 ? regionCity : "（未填）") +
                    "\r\n模型：" + (pickedModels.Count > 0 ? string.Join("、", pickedModels.ToArray()) : "（未安装）") +
                    "\r\n世界观：" + (pickedWorlds.Count > 0 ? string.Join("、", pickedWorlds.ToArray()) : "（未选择）") +
                    "\r\n\r\n";
                File.WriteAllText(Path.Combine(installDir, "安装信息.txt"), info, Encoding.UTF8);
            }
            catch (Exception) { }

            // 进度页至少显示 2.5 秒
            int spent = (int)(DateTime.Now - t0).TotalMilliseconds;
            if (spent < 5000) Thread.Sleep(5000 - spent);

            Status("自检中…", 98);
            try { RunDoctor(); } catch (Exception) { }

            Status("完成", 100);
            Log("");
            Log("✔ 安装完成");
            f.BeginInvoke((MethodInvoker)delegate { busy = false; Go(8); });
        }
        catch (Exception ex)
        {
            Log("✘ 安装失败：" + ex.Message);
            Status("安装失败", -1);
            f.BeginInvoke((MethodInvoker)delegate
            {
                busy = false;
                MessageBox.Show("安装失败：" + ex.Message, "睦子米 安装程序", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Go(6);
            });
        }
    }

    // 把安装时填的称呼 / 地区写进配置与人设文件（设计上不再把「鸣子」写死）
    static void ApplyPersonaAndRegion()
    {
        try
        {
            string cfgEx = Path.Combine(installDir, "config.example.yaml");
            string cfg = Path.Combine(installDir, "config.yaml");
            if (!File.Exists(cfg) && File.Exists(cfgEx))
            {
                File.Copy(cfgEx, cfg);
                Log("已由 config.example.yaml 生成 config.yaml");
            }

            string name = personaName.Length > 0 ? personaName : "你";

            if (File.Exists(cfg))
            {
                string s = File.ReadAllText(cfg, Encoding.UTF8);
                s = s.Replace("柒鹿鸣", name).Replace("鸣子", name);
                if (regionCity.Length > 0)
                {
                    string safe = regionCity.Replace("\"", "");
                    s = System.Text.RegularExpressions.Regex.Replace(s,
                        "(?m)^(\\s*weather_city:\\s*).*$", "$1\"" + safe + "\"");
                }
                File.WriteAllText(cfg, s, new UTF8Encoding(false));
                Log("config.yaml：称呼=" + name + "，天气城市=" + (regionCity.Length > 0 ? regionCity : "（保持默认）"));
            }

            // 后端选择：分发版用知识网关（qq-multi-model.exe 不再随包）
            File.WriteAllText(Path.Combine(installDir, "backend.txt"), "gateway\r\n", new UTF8Encoding(false));
            Log("backend.txt 已写入：gateway");

            string core = Path.Combine(installDir, "knowledge", "core.md");
            if (File.Exists(core))
            {
                string s = File.ReadAllText(core, Encoding.UTF8);
                s = s.Replace("柒鹿鸣", name).Replace("鸣子", name);
                File.WriteAllText(core, s, new UTF8Encoding(false));
                Log("knowledge\\core.md：称呼已替换为 " + name);
            }

            // 给控制台/其他模块读的一份结构化记录
            string aliasJson = "";
            string[] als = personaAlias.Split(new char[] { ',', '，', ';', '；' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < als.Length; i++)
            {
                string a = als[i].Trim().Replace("\"", "");
                if (a.Length == 0) continue;
                if (aliasJson.Length > 0) aliasJson += ",";
                aliasJson += "\"" + a + "\"";
            }
            string pj = Path.Combine(installDir, "panel-data", "persona.json");
            Directory.CreateDirectory(Path.GetDirectoryName(pj));
            string json = "{\"name\":\"" + name + "\",\"aliases\":[" + aliasJson + "]," +
                          "\"region\":{\"country\":\"" + regionCountry + "\",\"city\":\"" + regionCity + "\"}}";
            File.WriteAllText(pj, json, new UTF8Encoding(false));
            Log("panel-data\\persona.json 已写入");

            if (personaQQ.Length > 0)
            {
                File.WriteAllText(Path.Combine(installDir, "main-qq.txt"), personaQQ + "\r\n", new UTF8Encoding(false));
                Log("main-qq.txt 已写入：" + personaQQ);
            }
        }
        catch (Exception ex) { Log("写称呼/地区失败：" + ex.Message); }
    }

    static void Junction(string link, string target)
    {
        ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/c mklink /J \"" + link + "\" \"" + target + "\"");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        using (Process p = Process.Start(psi))
        {
            p.StandardOutput.ReadToEnd();
            p.StandardError.ReadToEnd();
            p.WaitForExit(10000);
        }
    }

    // 启动目标：优先 MyGo 原生桌面端（desktop-app\睦子米.exe），没有则退回旧的 WebView2 壳（app\睦子米.exe）
    static string LauncherExe(string dir)
    {
        string p = Path.Combine(dir, "desktop-app", "睦子米.exe");
        if (File.Exists(p)) return p;
        return Path.Combine(dir, "app", "睦子米.exe");
    }

    static void MakeShortcut(string lnkPath, string target, string icon)
    {
        object sh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        object lnk = sh.GetType().InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { lnkPath });
        Type t = lnk.GetType();
        t.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { target });
        t.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { Path.GetDirectoryName(target) });
        t.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { icon + ",0" });
        t.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { "睦子米控制台" });
        t.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);
    }
}
