// 睦子米 在线安装引导程序（小体积）：
//   · 从 GitHub Release 获取安装清单；对直连 / gh-proxy.com 等镜像测速择优
//   · 分卷下载（3 线程并行 + 按 GitHub digest 校验 + 已完成分卷自动跳过 = 断点续传 + 真正可取消）
//   · 程序包 payload.zip 必下；语音包 voice.zip 可选；本地模型包 models.zip 可选
//   · 校验整包 SHA256 后启动完整安装向导 installer-full.exe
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
    const int PartWorkers = 3;

    static Form form;
    static Label lblTitle, lblStatus, lblPct;
    static ProgressBar bar;
    static TextBox txtLog;
    static CheckBox chkVoice, chkModels;
    static Button btnClose;

    static string workDir;
    static long totalAll = 0, doneAll = 0;
    static volatile bool cancelRequested = false;
    static volatile Exception workerError = null;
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
        form.Width = 640; form.Height = 420;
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
        bar.Location = new Point(22, 86); bar.Width = 580; bar.Height = 20;
        form.Controls.Add(bar);

        lblPct = new Label();
        lblPct.Text = "";
        lblPct.AutoSize = true; lblPct.Location = new Point(22, 112);
        form.Controls.Add(lblPct);

        chkVoice = new CheckBox();
        chkVoice.Text = "同时下载语音包（约 15 GB：TTS / ASR，不勾可稍后在安装目录补装）";
        chkVoice.AutoSize = true; chkVoice.Location = new Point(22, 140);
        chkVoice.Checked = true;
        form.Controls.Add(chkVoice);

        chkModels = new CheckBox();
        chkModels.Text = "同时下载本地模型包（约 42 GB，可稍后在安装目录补装）";
        chkModels.AutoSize = true; chkModels.Location = new Point(22, 166);
        form.Controls.Add(chkModels);

        txtLog = new TextBox();
        txtLog.Multiline = true; txtLog.ReadOnly = true; txtLog.ScrollBars = ScrollBars.Vertical;
        txtLog.Location = new Point(22, 198); txtLog.Width = 580; txtLog.Height = 150;
        txtLog.BackColor = Color.White;
        form.Controls.Add(txtLog);

        btnClose = new Button();
        btnClose.Text = "取消";
        btnClose.Location = new Point(520, 358); btnClose.Width = 82;
        btnClose.Click += delegate { cancelRequested = true; form.Close(); };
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

    // 小文件（API 清单等）：只走直连 + 重试（镜像前缀不适用于 api.github.com）
    static Dictionary<string, string> DownloadSmall(string url, int timeoutMs)
    {
        Exception last = null;
        for (int attempt = 0; attempt < 6; attempt++)
        {
            if (cancelRequested) throw new Exception("已取消");
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = timeoutMs; req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "MutsumiInstaller/2.0"; req.AllowAutoRedirect = true;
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
            Dictionary<string, string> digests = new Dictionary<string, string>();
            foreach (object ao in (object[])rel["assets"])
            {
                Dictionary<string, object> a = ao as Dictionary<string, object>;
                if (a == null) continue;
                string n = Convert.ToString(a["name"]);
                assets[n] = Convert.ToString(a["browser_download_url"]);
                sizes[n] = a.ContainsKey("size") ? Convert.ToInt64(a["size"]) : 0;
                digests[n] = a.ContainsKey("digest") ? Convert.ToString(a["digest"]) : "";
            }
            AssetInfo.Set(digests, sizes);

            string fullExe = Path.Combine(workDir, "installer-full.exe");
            string manifest = Path.Combine(workDir, "installer-manifest.json");
            string payloadSha = Path.Combine(workDir, "payload.sha256");
            string payloadZip = Path.Combine(workDir, "payload.zip");
            string voiceSha = Path.Combine(workDir, "voice.sha256");
            string voiceZip = Path.Combine(workDir, "voice.zip");
            string modelsSha = Path.Combine(workDir, "models.sha256");
            string modelsZip = Path.Combine(workDir, "models.zip");

            if (assets.ContainsKey("installer-full.exe") && !File.Exists(fullExe)) DownloadAsset(assets["installer-full.exe"], fullExe, "完整安装向导");
            if (assets.ContainsKey("installer-manifest.json") && !File.Exists(manifest)) DownloadAsset(assets["installer-manifest.json"], manifest, "安装清单");
            if (assets.ContainsKey("payload.sha256") && !File.Exists(payloadSha)) DownloadAsset(assets["payload.sha256"], payloadSha, "payload 校验文件");

            bool wantVoice = chkVoice.Checked && (HasArchive(assets, "voice.zip"));
            if (wantVoice && assets.ContainsKey("voice.sha256") && !File.Exists(voiceSha)) DownloadAsset(assets["voice.sha256"], voiceSha, "语音包校验文件");
            bool wantModels = chkModels.Checked;
            if (wantModels && assets.ContainsKey("models.sha256") && !File.Exists(modelsSha)) DownloadAsset(assets["models.sha256"], modelsSha, "模型校验文件");

            // 1) 程序包（必下）
            DownloadArchive(assets, "payload", payloadZip, payloadSha, "安装包 payload", true);

            // 2) 语音包（可选）
            if (wantVoice)
                DownloadArchive(assets, "voice", voiceZip, voiceSha, "语音包 voice", true);
            else if (chkVoice.Checked)
                Log("该 Release 没有单独的语音包分卷，跳过（程序包内已含或不含均可继续安装）");

            // 3) 本地模型包（可选）
            if (wantModels)
            {
                if (HasArchive(assets, "models.zip")) DownloadArchive(assets, "models", modelsZip, modelsSha, "本地模型包 models", true);
                else Log("该 Release 没有附带本地模型包，跳过模型下载（可稍后运行 还原模型.bat）");
            }

            if (!File.Exists(fullExe)) throw new Exception("Release 中缺少 installer-full.exe（完整安装向导）");
            Log("启动完整安装向导…");
            ProcessStartInfo psi = new ProcessStartInfo(fullExe);
            psi.WorkingDirectory = workDir;
            psi.UseShellExecute = true;
            Process.Start(psi);
            try { form.Invoke((MethodInvoker)delegate { form.Close(); }); } catch (Exception) { }
        }
        catch (Exception ex)
        {
            Log("失败：" + ex.Message);
            SetStatus("下载失败：第 " + ex.Message);
            try
            {
                form.Invoke((MethodInvoker)delegate {
                    btnClose.Enabled = true; btnClose.Text = "关闭";
                });
            }
            catch (Exception) { }
        }
    }

    static bool HasArchive(Dictionary<string, string> assets, string zipName)
    {
        if (assets.ContainsKey(zipName)) return true;
        foreach (string n in assets.Keys) if (n.StartsWith(zipName + ".part")) return true;
        return false;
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

    // 下载一个归档（单文件或分卷）：支持已下载分卷续传、3 线程并行、每卷 digest 校验、整包 SHA256 校验
    static void DownloadArchive(Dictionary<string, string> assetsBase, string baseName, string destZip, string shaFile, string label, bool parallel)
    {
        Dictionary<string, string> assets = assetsBase;
        if (File.Exists(destZip) && VerifySha(destZip, shaFile))
        {
            Log(label + "：已存在且校验通过，跳过下载");
            return;
        }
        List<string> parts = PartsOf(assets, baseName);
        if (parts.Count == 0) throw new Exception("Release 中缺少 " + baseName + ".zip（或其分卷）");
        string partsDir = destZip + ".parts";
        Directory.CreateDirectory(partsDir);
        // 上次取消/断电残留的半截临时文件清掉（已完成的正式分卷保留，用于续传）
        try { foreach (string tf in Directory.GetFiles(partsDir, "*.tmp")) { try { File.Delete(tf); } catch (Exception) { } } } catch (Exception) { }

        List<string> todo = new List<string>();
        long skippedBytes = 0;
        foreach (string n in parts)
        {
            string f = Path.Combine(partsDir, n);
            if (File.Exists(f) && VerifyPart(f, n)) { skippedBytes += AssetInfo.Size(n); continue; }
            if (File.Exists(f)) { try { File.Delete(f); } catch (Exception) { } }
            todo.Add(n);
        }
        long totalTodo = 0;
        foreach (string n in todo) totalTodo += AssetInfo.Size(n);
        totalAll = totalTodo; doneAll = 0;
        Log(label + "：" + parts.Count + " 卷，共 " + FmtMB(AssetInfo.TotalSize(parts)) + "；已完成 " + FmtMB(skippedBytes) + "，待下载 " + FmtMB(totalTodo));
        SetProgress(0, Math.Max(1, totalTodo), "0.0 / " + FmtMB(totalTodo));

        if (todo.Count > 0)
        {
            List<int> order = RankMirrors(assets[todo[0]]);
            workerError = null;
            int next = -1;
            int workers = parallel ? Math.Min(PartWorkers, todo.Count) : 1;
            Thread[] threads = new Thread[workers];
            for (int w = 0; w < workers; w++)
            {
                threads[w] = new Thread(delegate() {
                    while (true)
                    {
                        if (cancelRequested) { workerError = new Exception("已取消"); return; }
                        if (workerError != null) return;
                        int idx = Interlocked.Increment(ref next);
                        if (idx >= todo.Count) return;
                        string n = todo[idx];
                        try { DownloadPart(n, assets[n], partsDir, order); }
                        catch (Exception e) { workerError = e; return; }
                    }
                });
                threads[w].IsBackground = true;
                threads[w].Start();
            }
            foreach (Thread t in threads) t.Join();
            if (workerError != null) throw workerError;
        }

        // 合并分卷 -> destZip
        Log("正在合并分卷…");
        SetStatus("合并 " + baseName + ".zip …");
        string tmpZip = destZip + ".downloading";
        using (FileStream output = new FileStream(tmpZip, FileMode.Create, FileAccess.Write))
        {
            foreach (string n in parts)
            {
                if (cancelRequested) throw new Exception("已取消");
                using (FileStream src = File.OpenRead(Path.Combine(partsDir, n)))
                {
                    byte[] buf = new byte[1024 * 1024];
                    int r;
                    while ((r = src.Read(buf, 0, buf.Length)) > 0) output.Write(buf, 0, r);
                }
            }
        }
        if (File.Exists(destZip)) File.Delete(destZip);
        File.Move(tmpZip, destZip);
        try { Directory.Delete(partsDir, true); } catch (Exception) { }
        if (!VerifySha(destZip, shaFile)) throw new Exception(baseName + ".zip 整包校验失败（SHA256 不匹配）");
        Log(label + " 下载并校验完成");
    }

    static string FmtMB(double bytes) { return (bytes / 1048576.0).ToString("0") + " MB"; }

    static bool VerifyPart(string file, string name)
    {
        long exp = AssetInfo.Size(name);
        if (exp > 0 && new FileInfo(file).Length != exp) return false;
        string dg = AssetInfo.Digest(name);
        if (string.IsNullOrEmpty(dg)) return true;
        return "sha256:" + Sha256File(file) == dg;
    }

    static string Sha256File(string file)
    {
        using (SHA256 sha = SHA256.Create())
        using (FileStream fs = File.OpenRead(file))
            return BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
    }

    static void DownloadPart(string name, string url, string partsDir, List<int> order)
    {
        string finalPath = Path.Combine(partsDir, name);
        string tmpPath = finalPath + ".tmp";
        Exception last = null;
        for (int round = 0; round < 2; round++)
        {
            foreach (int mi in order)
            {
                if (cancelRequested) throw new Exception("已取消");
                try
                {
                    using (FileStream fs = new FileStream(tmpPath, FileMode.Create, FileAccess.Write))
                    {
                        DownloadOne(MirrorPrefixes[mi] + url, fs);
                    }
                    if (!VerifyPart(tmpPath, name)) throw new Exception("digest 校验不匹配");
                    if (File.Exists(finalPath)) File.Delete(finalPath);
                    File.Move(tmpPath, finalPath);
                    Log("  完成 " + name + "（" + MirrorNames[mi] + "）");
                    return;
                }
                catch (Exception e)
                {
                    last = e;
                    try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch (Exception) { }
                    if (cancelRequested) throw new Exception("已取消");
                    Log("  " + name + " 走 " + MirrorNames[mi] + " 失败：" + e.Message);
                }
            }
            if (round == 0) Log("  " + name + " 本轮镜像都失败，重试一次…");
        }
        throw new Exception("下载 " + name + " 失败：" + (last != null ? last.Message : "未知错误"));
    }

    static List<int> RankMirrors(string sampleUrl)
    {
        List<KeyValuePair<int, double>> speeds = new List<KeyValuePair<int, double>>();
        for (int i = 0; i < MirrorPrefixes.Length; i++)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(MirrorPrefixes[i] + sampleUrl);
                req.Timeout = 5000; req.ReadWriteTimeout = 5000;
                req.UserAgent = "MutsumiInstaller/2.0";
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

    static void DownloadAsset(string url, string dest, string label)
    {
        SetStatus("下载 " + label + "…");
        Exception last = null;
        for (int round = 0; round < 3; round++)
        {
            foreach (string pre in MirrorPrefixes)
            {
                if (cancelRequested) throw new Exception("已取消");
                try
                {
                    using (FileStream fs = new FileStream(dest, FileMode.Create, FileAccess.Write))
                        DownloadOne(pre + url, fs);
                    return;
                }
                catch (Exception e) { last = e; }
            }
            Thread.Sleep(700);
        }
        throw new Exception("下载 " + label + " 失败：" + (last != null ? last.Message : "未知错误"));
    }

    static void DownloadOne(string url, Stream output)
    {
        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
        req.Timeout = 30000; req.ReadWriteTimeout = 30000;
        req.UserAgent = "MutsumiInstaller/2.0"; req.AllowAutoRedirect = true;
        using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
        using (Stream s = resp.GetResponseStream())
        {
            byte[] buf = new byte[65536];
            int n;
            while ((n = s.Read(buf, 0, buf.Length)) > 0)
            {
                if (cancelRequested) throw new Exception("已取消");
                output.Write(buf, 0, n);
                long dd = Interlocked.Add(ref doneAll, n);
                if (totalAll > 0)
                {
                    SetProgress(dd, totalAll, (dd / 1048576.0).ToString("0") + " / " + (totalAll / 1048576.0).ToString("0") + " MB");
                }
            }
        }
    }

    static bool VerifySha(string file, string shaFile)
    {
        try
        {
            if (!File.Exists(shaFile)) return false;   // 有分卷时没有校验文件不算通过，强制重新校验/下载
            string expected = File.ReadAllText(shaFile).Trim().Split(' ')[0].Trim().ToLowerInvariant();
            return Sha256File(file) == expected;
        }
        catch (Exception) { return false; }
    }

    static class AssetInfo
    {
        static Dictionary<string, string> digests = new Dictionary<string, string>();
        static Dictionary<string, long> sizes = new Dictionary<string, long>();
        public static void Set(Dictionary<string, string> d, Dictionary<string, long> s) { digests = d; sizes = s; }
        public static string Digest(string name) { return digests.ContainsKey(name) ? digests[name] : ""; }
        public static long Size(string name) { return sizes.ContainsKey(name) ? sizes[name] : 0; }
        public static long TotalSize(List<string> names) { long t = 0; foreach (string n in names) t += Size(n); return t; }
    }
}
