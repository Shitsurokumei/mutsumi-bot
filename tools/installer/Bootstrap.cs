// 睦子米 在线安装引导程序（小体积）：从 GitHub Release 获取安装清单，
// 在不同下载镜像间测速择优，下载 payload（及可选本地模型）分卷并校验 SHA256，
// 然后启动完整安装向导。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static class Bootstrap
{
    const string Repo = "Shitsurokumei/mutsumi-bot";
    const string ApiUrl = "https://api.github.com/repos/" + Repo + "/releases?per_page=30";
    static readonly string[] MirrorPrefixes = new string[] {
        "", "https://gh-proxy.com/", "https://ghfast.top/", "https://ghproxy.net/", "https://mirror.ghproxy.com/"
    };
    static readonly string[] MirrorNames = new string[] {
        "GitHub 直连", "gh-proxy.com", "ghfast.top", "ghproxy.net", "mirror.ghproxy.com"
    };

    static Form form;
    static Label lblTitle, lblStatus, lblPct;
    static ProgressBar bar;
    static TextBox txtLog;
    static CheckBox chkModels;
    static Button btnClose;

    static string workDir;
    static long totalAll = 0, doneAll = 0;
    static readonly object logLock = new object();

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        workDir = AppDomain.CurrentDomain.BaseDirectory;
        // 不让 .NET 缓存失败的 DNS 结果：github 域名解析会轮换到不可达 IP，每次重试重新解析
        ServicePointManager.DnsRefreshTimeout = 0;
        // .NET Framework 默认可能只开 TLS 1.0，GitHub 要求 TLS 1.2+
        ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls;
        BuildUi();
        form.Shown += delegate { Thread t = new Thread(Work); t.IsBackground = true; t.Start(); };
        Application.Run(form);
    }

    static void BuildUi()
    {
        form = new Form();
        form.Text = "睦子米 在线安装程序";
        form.Width = 620; form.Height = 360;
        form.StartPosition = FormStartPosition.CenterScreen;
        form.BackColor = Color.FromArgb(247, 248, 252);
        form.FormBorderStyle = FormBorderStyle.FixedSingle;
        form.MaximizeBox = false;

        lblTitle = new Label();
        lblTitle.Text = "睦子米 · 在线安装";
        lblTitle.Font = new Font("Microsoft YaHei UI", 14F, FontStyle.Bold);
        lblTitle.AutoSize = true; lblTitle.Location = new Point(20, 18);
        form.Controls.Add(lblTitle);

        lblStatus = new Label();
        lblStatus.Text = "准备连接 GitHub…";
        lblStatus.AutoSize = true; lblStatus.Location = new Point(22, 58);
        form.Controls.Add(lblStatus);

        bar = new ProgressBar();
        bar.Location = new Point(22, 86); bar.Width = 560; bar.Height = 20;
        form.Controls.Add(bar);

        lblPct = new Label();
        lblPct.Text = "";
        lblPct.AutoSize = true; lblPct.Location = new Point(22, 112);
        form.Controls.Add(lblPct);

        chkModels = new CheckBox();
        chkModels.Text = "同时下载本地模型包（约 28 GB，可稍后在安装目录补装）";
        chkModels.AutoSize = true; chkModels.Location = new Point(22, 140);
        form.Controls.Add(chkModels);

        txtLog = new TextBox();
        txtLog.Multiline = true; txtLog.ReadOnly = true; txtLog.ScrollBars = ScrollBars.Vertical;
        txtLog.Location = new Point(22, 170); txtLog.Width = 560; txtLog.Height = 120;
        txtLog.BackColor = Color.White;
        form.Controls.Add(txtLog);

        btnClose = new Button();
        btnClose.Text = "取消";
        btnClose.Location = new Point(500, 298); btnClose.Width = 82;
        btnClose.Click += delegate { form.Close(); };
        form.Controls.Add(btnClose);
    }

    static void Log(string msg)
    {
        lock (logLock)
        {
            try
            {
                txtLog.Invoke((MethodInvoker)delegate {
                    txtLog.AppendText(DateTime.Now.ToString("HH:mm:ss") + "  " + msg + "\r\n");
                });
            }
            catch (Exception) { }
        }
    }

    static void SetStatus(string s)
    {
        try { lblStatus.Invoke((MethodInvoker)delegate { lblStatus.Text = s; }); } catch (Exception) { }
    }

    static void SetProgress(long done, long total, string label)
    {
        try
        {
            bar.Invoke((MethodInvoker)delegate {
                bar.Maximum = (int)Math.Max(1, Math.Min(1000000, total));
                bar.Value = (int)Math.Max(0, Math.Min(bar.Maximum, done));
                lblPct.Text = label ?? (total > 0 ? (done * 100 / total).ToString("0.0") + "%" : "");
            });
        }
        catch (Exception) { }
    }

    static Dictionary<string, string> DownloadSmall(string url, int timeoutMs)
    {
        Exception last = null;
        // 只走直连（镜像前缀不适用于 api.github.com）；本机 github 域名的 DNS 会在多个 IP 间轮换，
        // 部分 IP 不可达，单次超时后重试（配合 DnsRefreshTimeout=0 重新解析）即可命中可用 IP
        for (int attempt = 0; attempt < 6; attempt++)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = timeoutMs; req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "MutsumiInstaller/1.0"; req.AllowAutoRedirect = true;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream s = resp.GetResponseStream())
                using (StreamReader r = new StreamReader(s, Encoding.UTF8))
                    return new Dictionary<string, string> { { "prefix", "" }, { "text", r.ReadToEnd() } };
            }
            catch (Exception e) { last = e; Thread.Sleep(600); }
        }
        throw new Exception("下载失败：" + (last != null ? last.Message : "未知错误"));
    }

    static Dictionary<string, object> FindRelease()
    {
        Dictionary<string, string> got = DownloadSmall(ApiUrl, 10000);
        JavaScriptSerializer js = new JavaScriptSerializer();
        js.MaxJsonLength = 8 * 1024 * 1024;
        object[] rels = js.DeserializeObject(got["text"]) as object[];
        if (rels == null) throw new Exception("GitHub 返回格式异常");
        foreach (object o in rels)
        {
            Dictionary<string, object> r = o as Dictionary<string, object>;
            if (r == null) continue;
            if (r.ContainsKey("draft") && Convert.ToBoolean(r["draft"])) continue;
            object[] assets = r.ContainsKey("assets") ? r["assets"] as object[] : null;
            if (assets == null) continue;
            bool hasPayload = false;
            foreach (object ao in assets)
            {
                Dictionary<string, object> a = ao as Dictionary<string, object>;
                if (a == null) continue;
                string n = Convert.ToString(a["name"]);
                if (n == "payload.zip" || n.StartsWith("payload.zip.part") || n.StartsWith("payload.part")) { hasPayload = true; break; }
            }
            if (hasPayload) return r;
        }
        throw new Exception("没有找到带安装包 payload 的 Release（需要在 GitHub 发布 installer 版本）");
    }

    static bool IsWritable(string dir)
    {
        try
        {
            string p = Path.Combine(dir, ".write-test-" + Guid.NewGuid().ToString("N"));
            File.WriteAllText(p, "x"); File.Delete(p); return true;
        }
        catch (Exception) { return false; }
    }

    static void Work()
    {
        try
        {
            if (!IsWritable(workDir))
            {
                workDir = Path.Combine(Path.GetTempPath(), "mutsumi-install");
                Directory.CreateDirectory(workDir);
            }
            Log("工作目录：" + workDir);
            SetStatus("读取 GitHub Release 清单…");
            Dictionary<string, object> rel = FindRelease();
            string tag = Convert.ToString(rel["tag_name"]);
            Log("找到发布版本：" + tag);
            Dictionary<string, string> assets = new Dictionary<string, string>();
            Dictionary<string, long> sizes = new Dictionary<string, long>();
            foreach (object ao in (object[])rel["assets"])
            {
                Dictionary<string, object> a = ao as Dictionary<string, object>;
                if (a == null) continue;
                string n = Convert.ToString(a["name"]);
                assets[n] = Convert.ToString(a["browser_download_url"]);
                sizes[n] = a.ContainsKey("size") ? Convert.ToInt64(a["size"]) : 0;
            }

            // 先下载完整安装向导 + 清单 + 校验文件
            string fullExe = Path.Combine(workDir, "installer-full.exe");
            string manifest = Path.Combine(workDir, "installer-manifest.json");
            string payloadSha = Path.Combine(workDir, "payload.sha256");
            string payloadZip = Path.Combine(workDir, "payload.zip");
            string modelsSha = Path.Combine(workDir, "models.sha256");
            string modelsZip = Path.Combine(workDir, "models.zip");

            if (assets.ContainsKey("installer-full.exe") && !File.Exists(fullExe)) DownloadAsset(assets["installer-full.exe"], fullExe, "完整安装向导");
            if (assets.ContainsKey("installer-manifest.json") && !File.Exists(manifest)) DownloadAsset(assets["installer-manifest.json"], manifest, "安装清单");
            if (assets.ContainsKey("payload.sha256") && !File.Exists(payloadSha)) DownloadAsset(assets["payload.sha256"], payloadSha, "payload 校验文件");

            // payload（单文件或分卷）
            List<string> payloadParts = PartsOf(assets, "payload");
            bool needPayload = !File.Exists(payloadZip) || !VerifySha(payloadZip, payloadSha);
            if (needPayload)
            {
                totalAll = 0; doneAll = 0;
                foreach (string n in payloadParts) totalAll += sizes.ContainsKey(n) ? sizes[n] : 0;
                Log("开始下载安装包 payload（" + payloadParts.Count + " 个文件，共 " + (totalAll / 1048576.0).ToString("0") + " MB）");
                DownloadParts(payloadParts, assets, payloadZip, "payload");
                if (File.Exists(payloadSha) && !VerifySha(payloadZip, payloadSha)) throw new Exception("payload 校验失败（SHA256 不匹配）");
                Log("payload 下载并校验完成");
            }
            else Log("payload.zip 已存在且校验通过，跳过下载");

            // 可选模型包
            bool wantModels = chkModels.Checked;
            if (wantModels)
            {
                if (assets.ContainsKey("models.sha256") && !File.Exists(modelsSha)) DownloadAsset(assets["models.sha256"], modelsSha, "模型校验文件");
                List<string> modelParts = PartsOf(assets, "models");
                if (modelParts.Count == 0)
                {
                    Log("该 Release 没有附带本地模型包，跳过模型下载（可稍后运行 还原模型.bat）");
                }
                else
                {
                    totalAll = 0; doneAll = 0;
                    foreach (string n in modelParts) totalAll += sizes.ContainsKey(n) ? sizes[n] : 0;
                    Log("开始下载本地模型包（" + modelParts.Count + " 个文件，共 " + (totalAll / 1048576.0).ToString("0") + " MB）");
                    DownloadParts(modelParts, assets, modelsZip, "models");
                    if (File.Exists(modelsSha) && !VerifySha(modelsZip, modelsSha)) throw new Exception("models.zip 校验失败（SHA256 不匹配）");
                    Log("本地模型包下载并校验完成");
                }
            }

            string runExe = File.Exists(fullExe) ? fullExe : null;
            if (runExe == null) throw new Exception("Release 中缺少 installer-full.exe（完整安装向导）");
            Log("启动完整安装向导…");
            ProcessStartInfo psi = new ProcessStartInfo(runExe);
            psi.WorkingDirectory = workDir;
            psi.UseShellExecute = true;
            Process.Start(psi);
            try { form.Invoke((MethodInvoker)delegate { form.Close(); }); } catch (Exception) { }
        }
        catch (Exception ex)
        {
            Log("失败：" + ex.Message);
            SetStatus("下载失败：" + ex.Message);
            try
            {
                form.Invoke((MethodInvoker)delegate {
                    btnClose.Enabled = true; btnClose.Text = "关闭";
                });
            }
            catch (Exception) { }
        }
    }

    static List<string> PartsOf(Dictionary<string, string> assets, string baseName)
    {
        List<string> single = new List<string>();
        List<string> parts = new List<string>();
        foreach (string n in assets.Keys)
        {
            if (n == baseName + ".zip") single.Add(n);
            else if (n.StartsWith(baseName + ".zip.part")) parts.Add(n);
        }
        if (single.Count > 0) return single;
        parts.Sort(StringComparer.OrdinalIgnoreCase);
        return parts;
    }

    static void DownloadAsset(string url, string dest, string label)
    {
        SetStatus("下载 " + label + "…");
        DownloadUrlWithMirrors(url, dest);
    }

    static void DownloadParts(List<string> names, Dictionary<string, string> assets, string destZip, string label)
    {
        // 先测速排序镜像（用第一个分卷的前 128KB）
        string firstUrl = assets[names[0]];
        List<int> order = RankMirrors(firstUrl);
        string partFile = destZip + ".part";
        if (File.Exists(partFile)) File.Delete(partFile);
        using (FileStream output = new FileStream(destZip + ".downloading", FileMode.Create, FileAccess.Write))
        {
            foreach (string n in names)
            {
                string url = assets[n];
                Log("下载 " + n + "…");
                bool ok = false;
                Exception last = null;
                // 每卷最多两轮（每轮遍历测速排序后的镜像）；先下到临时文件，成功再追加，避免失败重试时写坏目标文件
                for (int round = 0; round < 2 && !ok; round++)
                {
                    foreach (int mi in order)
                    {
                        try
                        {
                            using (FileStream tmp = new FileStream(partFile, FileMode.Create, FileAccess.Write))
                            {
                                DownloadOne(MirrorPrefixes[mi] + url, tmp, true);
                            }
                            using (FileStream src = File.OpenRead(partFile))
                            {
                                byte[] cbuf = new byte[65536];
                                int cn;
                                while ((cn = src.Read(cbuf, 0, cbuf.Length)) > 0) output.Write(cbuf, 0, cn);
                            }
                            try { File.Delete(partFile); } catch (Exception) { }
                            ok = true; break;
                        }
                        catch (Exception e)
                        {
                            last = e;
                            try { File.Delete(partFile); } catch (Exception) { }
                            Log("  镜像 " + MirrorNames[mi] + " 失败，换下一个：" + e.Message);
                        }
                    }
                    if (!ok && round == 0) Log("  本轮全部镜像失败，" + n + " 重试一次…");
                }
                if (!ok) throw new Exception("下载 " + n + " 失败：" + (last != null ? last.Message : "未知错误"));
            }
        }
        if (File.Exists(destZip)) File.Delete(destZip);
        File.Move(destZip + ".downloading", destZip);
    }

    static List<int> RankMirrors(string sampleUrl)
    {
        List<KeyValuePair<int, double>> speeds = new List<KeyValuePair<int, double>>();
        for (int i = 0; i < MirrorPrefixes.Length; i++)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(MirrorPrefixes[i] + sampleUrl);
                req.Timeout = 6000; req.ReadWriteTimeout = 6000;
                req.UserAgent = "MutsumiInstaller/1.0";
                req.AddRange(0, 131071);
                Stopwatch sw = Stopwatch.StartNew();
                long got = 0;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream s = resp.GetResponseStream())
                {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = s.Read(buf, 0, buf.Length)) > 0) { got += n; if (got >= 131072) break; }
                }
                sw.Stop();
                double sp = got / Math.Max(0.001, sw.Elapsed.TotalSeconds);
                speeds.Add(new KeyValuePair<int, double>(i, sp));
                Log("测速 " + MirrorNames[i] + "：" + (sp / 1024).ToString("0") + " KB/s");
            }
            catch (Exception e) { Log("测速 " + MirrorNames[i] + " 不可用"); }
        }
        if (speeds.Count == 0) throw new Exception("所有下载镜像都不可用，请检查网络");
        speeds.Sort(delegate(KeyValuePair<int, double> a, KeyValuePair<int, double> b) { return b.Value.CompareTo(a.Value); });
        List<int> order = new List<int>();
        foreach (KeyValuePair<int, double> kv in speeds) order.Add(kv.Key);
        for (int i = 0; i < MirrorPrefixes.Length; i++) if (!order.Contains(i)) order.Add(i);
        return order;
    }

    static void DownloadUrlWithMirrors(string url, string dest)
    {
        Exception last = null;
        for (int round = 0; round < 3; round++)
        {
            foreach (string pre in MirrorPrefixes)
            {
                try
                {
                    using (FileStream fs = new FileStream(dest, FileMode.Create, FileAccess.Write))
                    {
                        DownloadOne(pre + url, fs, false);
                    }
                    return;
                }
                catch (Exception e) { last = e; }
            }
            Thread.Sleep(700);
        }
        throw new Exception("下载失败：" + (last != null ? last.Message : "未知错误"));
    }

    static void DownloadOne(string url, Stream output, bool sizesSafe)
    {
        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
        req.Timeout = 30000; req.ReadWriteTimeout = 30000;
        req.UserAgent = "MutsumiInstaller/1.0"; req.AllowAutoRedirect = true;
        using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
        using (Stream s = resp.GetResponseStream())
        {
            byte[] buf = new byte[65536];
            int n;
            while ((n = s.Read(buf, 0, buf.Length)) > 0)
            {
                output.Write(buf, 0, n);
                doneAll += n;
                if (totalAll > 0)
                {
                    long dd = doneAll;
                    SetProgress(dd, totalAll, (dd / 1048576.0).ToString("0.0") + " / " + (totalAll / 1048576.0).ToString("0.0") + " MB");
                }
            }
        }
    }

    static bool VerifySha(string file, string shaFile)
    {
        try
        {
            if (!File.Exists(shaFile)) return true;
            string expected = File.ReadAllText(shaFile).Trim().Split(' ')[0].Trim().ToLowerInvariant();
            using (SHA256 sha = SHA256.Create())
            using (FileStream fs = File.OpenRead(file))
            {
                string got = BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
                return got == expected;
            }
        }
        catch (Exception) { return false; }
    }
}
