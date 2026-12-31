// 流水筆記 Windows 桌面小工具。用 Windows 內建的 C# 編譯器建置（C# 5），不需要安裝任何東西：見 build.ps1
// 平常貼在桌面最底層，不會蓋住其他視窗；按「顯示桌面」時仍然看得到。
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using Path = System.IO.Path;

[assembly: AssemblyTitle("流水筆記")]
[assembly: AssemblyProduct("流水筆記桌面小工具")]
[assembly: AssemblyVersion("1.0.0.0")]

class Note
{
    public string id, createdAt, updatedAt, source, text;
    public List<string> images = new List<string>();
    public bool pinned, done, deleted;
    public DateTime Local { get { return DateTime.Parse(createdAt, null, System.Globalization.DateTimeStyles.RoundtripKind).ToLocalTime(); } }
    public bool IsTodo { get { return Todo.IsMatch(text); } }
    public static readonly Regex Todo = new Regex(@"^(?:待辦|todo|\[ ?\])[\s:：]+", RegexOptions.IgnoreCase);
}

class ApiException : Exception
{
    public ApiException(string message) : base(message) { }
}

/// <summary>設定與快取；都用 Windows 帳號加密（DPAPI），放在程式旁的 data 資料夾</summary>
static class Store
{
    public static readonly bool Dev = Environment.GetEnvironmentVariable("FLOW_NOTES_DEV") == "1";
    static readonly string Dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Dev ? "data-dev" : "data");

    public static byte[] Read(string name)
    {
        try { return ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(Dir, name)), null, DataProtectionScope.CurrentUser); }
        catch (IOException) { return null; }
        catch (CryptographicException) { return null; }
    }
    public static void Write(string name, byte[] data)
    {
        Directory.CreateDirectory(Dir);
        string path = Path.Combine(Dir, name), temp = path + ".tmp";
        File.WriteAllBytes(temp, ProtectedData.Protect(data, null, DataProtectionScope.CurrentUser));
        if (File.Exists(path)) File.Delete(path);
        File.Move(temp, path);
    }
    public static Dictionary<string, object> ReadJson(string name)
    {
        var data = Read(name);
        return data == null ? null : Api.Json().Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(data));
    }
    public static void WriteJson(string name, object value) { Write(name, Encoding.UTF8.GetBytes(Api.Json().Serialize(value))); }
    public static void Clear() { if (Directory.Exists(Dir)) Directory.Delete(Dir, true); }
}

class Api
{
    public string Url, Key;
    public static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength = int.MaxValue }; }

    /// <summary>解析「一鍵連線」連結；只接受 Apps Script 網址，避免把筆記送到別處</summary>
    public static Api FromLink(string link)
    {
        var m = Regex.Match(link ?? "", @"#connect=([\w-]+)");
        if (!m.Success) throw new ApiException("請貼上整段連線連結（含 #connect=）");
        try
        {
            string b64 = m.Groups[1].Value.Replace('-', '+').Replace('_', '/');
            b64 = b64.PadRight((b64.Length + 3) / 4 * 4, '=');
            var data = Json().Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(Convert.FromBase64String(b64)));
            var api = new Api { Url = data["url"], Key = data["key"] };
            if (Regex.IsMatch(api.Url, @"^https://script\.google\.com/macros/s/[\w-]+/exec$") ||
                Store.Dev && api.Url.StartsWith("http://localhost:")) return api;
        }
        catch (FormatException) { }
        catch (ArgumentException) { }
        catch (KeyNotFoundException) { }
        throw new ApiException("連線連結不正確，請重新複製");
    }

    public Task<object> Call(string action, Dictionary<string, object> body)
    {
        return Task.Run(() =>
        {
            var payload = new Dictionary<string, object>(body);
            payload["key"] = Key;
            payload["action"] = action;
            var request = (HttpWebRequest)WebRequest.Create(Url);
            request.Method = "POST";
            request.ContentType = "text/plain;charset=utf-8";
            request.Timeout = request.ReadWriteTimeout = 60000;
            byte[] bytes = Encoding.UTF8.GetBytes(Json().Serialize(payload));
            using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
            string text;
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) text = reader.ReadToEnd();
            Dictionary<string, object> result;
            try { result = Json().Deserialize<Dictionary<string, object>>(text); }
            catch (ArgumentException) { throw new ApiException("後端沒有正確回應"); }
            if (!(bool)result["ok"]) throw new ApiException(Convert.ToString(result["error"]));
            return result["data"];
        });
    }
}

class Widget : Window
{
    const string AppUrl = "https://kmes101098-del.github.io/flow-notes/";
    const int MaxNotes = 80;
    static readonly string[] Week = { "週日", "週一", "週二", "週三", "週四", "週五", "週六" };

    readonly Dictionary<string, Note> notes = new Dictionary<string, Note>();
    readonly Dictionary<string, BitmapSource> thumbs = new Dictionary<string, BitmapSource>();
    readonly HashSet<string> loading = new HashSet<string>();
    readonly SemaphoreSlim imageGate = new SemaphoreSlim(2);
    readonly StackPanel list = new StackPanel();
    readonly ScrollViewer scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Hidden, Focusable = false };
    readonly ContentControl top = new ContentControl { Focusable = false };
    readonly TextBlock status = new TextBlock { FontSize = 12, Margin = new Thickness(0, 8, 0, 0), TextWrapping = TextWrapping.Wrap, Visibility = Visibility.Collapsed };
    readonly Button plus;
    readonly DispatcherTimer timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(60) };
    Api api;
    string cursor = "", drawnDay = "";
    bool syncing;

    static readonly Brush Ink = Solid("#F5F6F7"), Soft = Solid("#A9AEB3"), Line = Solid("#33FFFFFF"), Field = Solid("#26FFFFFF"),
        Blue = Solid("#4FA3E8"), Green = Solid("#4CAF62"), Amber = Solid("#F0B040"), Warn = Solid("#FFB199");
    static SolidColorBrush Solid(string hex)
    {
        var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        brush.Freeze();
        return brush;
    }

    Widget()
    {
        Title = "流水筆記";
        WindowStyle = WindowStyle.None;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        ShowInTaskbar = false;
        ShowActivated = false;
        ResizeMode = ResizeMode.CanResizeWithGrip;
        Width = 360; Height = 540; MinWidth = 260; MinHeight = 220;
        FontFamily = new FontFamily("Segoe UI, Microsoft JhengHei UI");
        FontSize = 16;
        Foreground = Ink;
        UseLayoutRounding = true;

        plus = RoundButton("＋", "新增筆記", (s, e) => ShowComposer());
        plus.HorizontalAlignment = HorizontalAlignment.Right;
        plus.VerticalAlignment = VerticalAlignment.Top;

        scroll.Content = list;
        var dock = new DockPanel();
        DockPanel.SetDock(top, Dock.Top);
        DockPanel.SetDock(status, Dock.Bottom);
        dock.Children.Add(top);
        dock.Children.Add(status);
        dock.Children.Add(scroll);
        var grid = new Grid { Margin = new Thickness(20, 18, 20, 16) };
        grid.Children.Add(dock);
        grid.Children.Add(plus);
        Content = new Border { CornerRadius = new CornerRadius(26), Background = Solid("#EB232528"), Child = grid };

        // 拖曳空白處可移動；按鈕和輸入框自己會處理點擊
        MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) { DragMove(); SaveBounds(); } };
        SizeChanged += (s, e) => { if (IsLoaded) SaveBounds(); };
        AllowDrop = true;
        Drop += (s, e) =>
        {
            var files = e.Data.GetData(DataFormats.FileDrop) as string[];
            if (files == null || api == null) return;
            ShowComposer();
            foreach (var f in files) composer.AddFile(f);
        };
        ContextMenu = BuildMenu();
        RestoreBounds_();
        SourceInitialized += (s, e) => Pin();
        Loaded += (s, e) => Start();
        timer.Tick += (s, e) => { if (drawnDay != DateTime.Now.ToString("yyyyMMdd")) Draw(); Sync(); };
    }

    /* ---------- 貼在桌面 ---------- */

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [StructLayout(LayoutKind.Sequential)]
    struct WindowPos { public IntPtr hwnd, after; public int x, y, cx, cy, flags; }

    void Pin()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        // 以桌面為擁有者，「顯示桌面」時才不會被收起來；TOOLWINDOW 讓它不出現在 Alt+Tab
        SetWindowLongPtr(hwnd, -8, FindWindow("Progman", null));
        SetWindowLongPtr(hwnd, -20, (IntPtr)(GetWindowLongPtr(hwnd, -20).ToInt64() | 0x80));
        HwndSource.FromHwnd(hwnd).AddHook((IntPtr h, int msg, IntPtr w, IntPtr l, ref bool handled) =>
        {
            if (msg == 0x46) // WM_WINDOWPOSCHANGING：永遠留在其他視窗下面
            {
                var pos = (WindowPos)Marshal.PtrToStructure(l, typeof(WindowPos));
                pos.after = (IntPtr)1;
                pos.flags &= ~4;
                Marshal.StructureToPtr(pos, l, false);
            }
            return IntPtr.Zero;
        });
    }

    void SaveBounds()
    {
        Store.WriteJson("window.dat", new Dictionary<string, object> { { "x", Left }, { "y", Top }, { "w", Width }, { "h", Height } });
    }

    void RestoreBounds_()
    {
        var area = SystemParameters.WorkArea;
        Left = area.Right - Width - 24;
        Top = area.Top + 24;
        var saved = Store.ReadJson("window.dat");
        if (saved == null) return;
        double x = Convert.ToDouble(saved["x"]), y = Convert.ToDouble(saved["y"]);
        Width = Math.Max(MinWidth, Convert.ToDouble(saved["w"]));
        Height = Math.Max(MinHeight, Convert.ToDouble(saved["h"]));
        // 拔掉外接螢幕後，別讓小工具留在看不到的地方
        double left = SystemParameters.VirtualScreenLeft, vtop = SystemParameters.VirtualScreenTop;
        if (x > left - Width + 80 && x < left + SystemParameters.VirtualScreenWidth - 80 &&
            y >= vtop && y < vtop + SystemParameters.VirtualScreenHeight - 80) { Left = x; Top = y; }
    }

    /* ---------- 選單 ---------- */

    static string StartupLink { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "流水筆記.lnk"); } }

    ContextMenu BuildMenu()
    {
        var menu = new ContextMenu { FontSize = 14 };
        Action<string, Action> add = (label, run) =>
        {
            var item = new MenuItem { Header = label };
            item.Click += (s, e) => run();
            menu.Items.Add(item);
        };
        add("新增筆記", ShowComposer);
        add("重新整理", Sync);
        add("開啟完整版", () => Process.Start(AppUrl));
        menu.Items.Add(new Separator());
        var startup = new MenuItem { Header = "開機時自動啟動" };
        startup.Click += (s, e) => ToggleStartup();
        menu.Items.Add(startup);
        menu.Opened += (s, e) => { startup.IsChecked = File.Exists(StartupLink); };
        add("重新連線…", () =>
        {
            if (MessageBox.Show("清除這個小工具的連線和快取？雲端的筆記不受影響。", "流水筆記", MessageBoxButton.OKCancel) != MessageBoxResult.OK) return;
            api = null; cursor = "";
            notes.Clear(); thumbs.Clear();
            Store.Clear();
            Draw();
            ShowConnect();
        });
        add("結束", Close);
        return menu;
    }

    static void ToggleStartup()
    {
        if (File.Exists(StartupLink)) { File.Delete(StartupLink); return; }
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(StartupLink);
        link.TargetPath = Assembly.GetExecutingAssembly().Location;
        link.WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory;
        link.Save();
    }

    /* ---------- 資料 ---------- */

    void Start()
    {
        var saved = Store.ReadJson("connection.dat");
        if (saved != null) api = new Api { Url = (string)saved["url"], Key = (string)saved["key"] };
        var cache = Store.ReadJson("notes.dat");
        if (cache != null && api != null) { Merge((IEnumerable)cache["notes"]); cursor = (string)cache["cursor"]; }
        Draw();
        timer.Start();
        if (api == null) ShowConnect(); else Sync();
    }

    bool Merge(IEnumerable items)
    {
        bool changed = false;
        foreach (Dictionary<string, object> d in items)
        {
            var n = new Note
            {
                id = (string)d["id"], createdAt = (string)d["createdAt"], updatedAt = (string)d["updatedAt"], source = (string)d["source"],
                text = (string)d["text"], pinned = (bool)d["pinned"], done = (bool)d["done"], deleted = (bool)d["deleted"]
            };
            foreach (object i in (IEnumerable)d["images"])
            {
                var image = i as Dictionary<string, object>;
                n.images.Add(image != null ? (string)image["key"] : (string)i);
            }
            Note old;
            if (notes.TryGetValue(n.id, out old) && old.updatedAt == n.updatedAt) continue;
            changed = true;
            if (n.deleted) notes.Remove(n.id); else notes[n.id] = n;
        }
        return changed;
    }

    async void Sync()
    {
        var target = api;
        if (target == null || syncing) return;
        syncing = true;
        try
        {
            var data = (Dictionary<string, object>)await target.Call("list", new Dictionary<string, object> { { "since", cursor } });
            if (api != target) return;
            bool changed = Merge((IEnumerable)data["notes"]);
            cursor = (string)data["cursor"];
            if (changed)
            {
                Store.WriteJson("notes.dat", new Dictionary<string, object> { { "cursor", cursor }, { "notes", notes.Values.ToList() } });
                Draw();
            }
            Say(null);
        }
        catch (Exception ex) { Say(Explain(ex)); }
        finally { syncing = false; }
    }

    static string Explain(Exception ex)
    {
        return ex is ApiException ? ex.Message : ex is WebException ? "目前離線，連上網路後會自動更新" : "發生錯誤：" + ex.Message;
    }

    void Say(string message)
    {
        status.Text = message ?? "";
        status.Foreground = Warn;
        status.Visibility = message == null ? Visibility.Collapsed : Visibility.Visible;
    }

    async void Toggle(Note n)
    {
        n.done = !n.done;
        Draw();
        try
        {
            await api.Call("patch", new Dictionary<string, object> { { "id", n.id }, { "changes", new Dictionary<string, object> { { "done", n.done } } } });
            Sync();
        }
        catch (Exception ex) { n.done = !n.done; Draw(); Say(Explain(ex)); }
    }

    /* ---------- 清單 ---------- */

    static string DayLabel(DateTime day)
    {
        string date = (day.Year == DateTime.Now.Year ? "" : day.Year + "年 ") + day.Month + "月 " + day.Day + "日, " + Week[(int)day.DayOfWeek];
        return day == DateTime.Today ? "今天, " + date : day == DateTime.Today.AddDays(-1) ? "昨天, " + date : date;
    }

    void Draw()
    {
        drawnDay = DateTime.Now.ToString("yyyyMMdd");
        list.Children.Clear();
        AddDay(DateTime.Today, true);
        var shown = notes.Values.OrderByDescending(n => n.createdAt, StringComparer.Ordinal).Take(MaxNotes).ToList();
        if (shown.Count == 0 || shown[0].Local.Date != DateTime.Today)
            list.Children.Add(new TextBlock { Text = "今天沒有筆記", FontSize = 15, Margin = new Thickness(0, 0, 0, 16) });
        var day = DateTime.Today;
        foreach (var n in shown)
        {
            if (n.Local.Date != day) { day = n.Local.Date; AddDay(day, false); }
            list.Children.Add(Row(n));
        }
    }

    void AddDay(DateTime day, bool first)
    {
        list.Children.Add(new TextBlock
        {
            Text = DayLabel(day), FontSize = 18, FontWeight = FontWeights.Bold,
            Margin = new Thickness(0, first ? 3 : 14, first ? 44 : 0, first ? 14 : 10)
        });
    }

    UIElement Row(Note n)
    {
        var bar = new Rectangle { Width = 5, RadiusX = 2.5, RadiusY = 2.5, MinHeight = 20, Margin = new Thickness(0, 2, 10, 2), Fill = n.IsTodo ? Amber : n.source == "line" ? Green : Blue };
        var body = new StackPanel();
        if (n.text != "")
        {
            string text = n.IsTodo ? Note.Todo.Replace(n.text, "") : n.text;
            var block = new TextBlock { TextWrapping = TextWrapping.Wrap, TextTrimming = TextTrimming.CharacterEllipsis, MaxHeight = 88, LineHeight = 22, FontSize = 15.5 };
            if (n.IsTodo && n.done) { block.Foreground = Soft; block.TextDecorations = TextDecorations.Strikethrough; }
            block.Text = text;
            body.Children.Add(block);
        }
        if (n.images.Count > 0)
        {
            var photos = new WrapPanel { Margin = new Thickness(0, n.text == "" ? 0 : 6, 0, 0) };
            foreach (var key in n.images.Take(3)) photos.Children.Add(Photo(n, key));
            if (n.images.Count > 3) photos.Children.Add(new TextBlock { Text = "＋" + (n.images.Count - 3), Foreground = Soft, VerticalAlignment = VerticalAlignment.Center });
            body.Children.Add(photos);
        }
        var row = new DockPanel { Background = Brushes.Transparent };
        DockPanel.SetDock(bar, Dock.Left);
        row.Children.Add(bar);
        var time = new TextBlock { Text = n.Local.ToString("HH:mm"), FontSize = 12, Foreground = Soft, Margin = new Thickness(8, 3, 0, 0) };
        DockPanel.SetDock(time, Dock.Right);
        row.Children.Add(time);
        if (n.IsTodo)
        {
            var check = new CheckBox { IsChecked = n.done, Margin = new Thickness(0, 4, 8, 0), VerticalAlignment = VerticalAlignment.Top, Cursor = Cursors.Hand };
            System.Windows.Automation.AutomationProperties.SetName(check, "完成");
            check.Click += (s, e) => Toggle(n);
            DockPanel.SetDock(check, Dock.Left);
            row.Children.Add(check);
        }
        row.Children.Add(body);
        row.ToolTip = n.text.Length > 60 ? new ToolTip { Content = new TextBlock { Text = n.text, TextWrapping = TextWrapping.Wrap, MaxWidth = 420 } } : null;
        return new Border { BorderBrush = Line, BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(0, 0, 0, 10), Margin = new Thickness(0, 0, 0, 10), Child = row };
    }

    UIElement Photo(Note n, string key)
    {
        string path = n.id + "_" + key;
        var image = new Image { Stretch = Stretch.UniformToFill };
        BitmapSource ready;
        if (thumbs.TryGetValue(path, out ready)) image.Source = ready; else LoadThumb(n.id, key, path);
        var button = new Button { Content = image, Template = Flat(8), Background = Field, Width = 68, Height = 68, Margin = new Thickness(0, 0, 6, 0), Cursor = Cursors.Hand, ToolTip = "開啟完整版" };
        button.Clip = new RectangleGeometry(new Rect(0, 0, 68, 68), 8, 8);
        button.Click += (s, e) => Process.Start(AppUrl);
        return button;
    }

    async void LoadThumb(string id, string key, string path)
    {
        if (!loading.Add(path)) return;
        var target = api;
        await imageGate.WaitAsync();
        try
        {
            string file = "img-" + path + ".dat";
            byte[] bytes = Store.Read(file);
            if (bytes == null)
            {
                var data = (Dictionary<string, object>)await target.Call("image", new Dictionary<string, object> { { "id", id }, { "imageKey", key } });
                bytes = Encode(Decode(Convert.FromBase64String((string)data["data"]), 200));
                if (api != target) return;
                Store.Write(file, bytes);
            }
            thumbs[path] = Decode(bytes, 0);
            Draw();
        }
        catch (Exception ex) { Debug.WriteLine(ex); } // 下次重畫時再試
        finally { imageGate.Release(); loading.Remove(path); }
    }

    public static BitmapSource Decode(byte[] bytes, int width)
    {
        var image = new BitmapImage();
        image.BeginInit();
        image.CacheOption = BitmapCacheOption.OnLoad;
        if (width > 0) image.DecodePixelWidth = width;
        image.StreamSource = new MemoryStream(bytes);
        image.EndInit();
        image.Freeze();
        return image;
    }

    public static byte[] Encode(BitmapSource source)
    {
        var encoder = new JpegBitmapEncoder { QualityLevel = 85 };
        encoder.Frames.Add(BitmapFrame.Create(source));
        using (var stream = new MemoryStream()) { encoder.Save(stream); return stream.ToArray(); }
    }

    /* ---------- 輸入 ---------- */

    Composer composer;

    void ShowComposer()
    {
        if (api == null) { ShowConnect(); return; }
        if (composer == null) composer = new Composer(this);
        top.Content = composer;
        plus.Visibility = Visibility.Collapsed;
        Activate();
        Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() => composer.Box.Focus()));
    }

    void HideTop()
    {
        top.Content = null;
        plus.Visibility = Visibility.Visible;
    }

    void ShowConnect()
    {
        plus.Visibility = Visibility.Collapsed;
        var box = Input(false);
        var panel = new StackPanel { Margin = new Thickness(0, 0, 0, 16) };
        panel.Children.Add(new TextBlock { Text = "連線到流水筆記", FontSize = 18, FontWeight = FontWeights.Bold, Margin = new Thickness(0, 3, 0, 8) });
        panel.Children.Add(new TextBlock { Text = "在 LINE 傳「筆記 登入」，把回覆的整段連結貼到這裡。", TextWrapping = TextWrapping.Wrap, FontSize = 14, Foreground = Soft, Margin = new Thickness(0, 0, 0, 10) });
        panel.Children.Add(box);
        var go = TextButton("連線", true);
        go.HorizontalAlignment = HorizontalAlignment.Left;
        go.Margin = new Thickness(0, 10, 0, 0);
        go.Click += async (s, e) =>
        {
            go.IsEnabled = false;
            try
            {
                var next = Api.FromLink(box.Text);
                await next.Call("list", new Dictionary<string, object> { { "since", "9999" } });
                Store.WriteJson("connection.dat", new Dictionary<string, object> { { "url", next.Url }, { "key", next.Key } });
                api = next;
                Say(null);
                HideTop();
                Sync();
            }
            catch (Exception ex) { Say(Explain(ex)); }
            finally { go.IsEnabled = true; }
        };
        panel.Children.Add(go);
        top.Content = panel;
    }

    class Composer : StackPanel
    {
        public readonly TextBox Box = Input(true);
        readonly WrapPanel previews = new WrapPanel();
        readonly List<byte[]> images = new List<byte[]>();
        readonly Widget owner;
        readonly Button send = TextButton("記下", true);
        string draftId = Guid.NewGuid().ToString("N"); // 重送時用同一個 ID，後端不會重複新增

        public Composer(Widget owner)
        {
            this.owner = owner;
            Margin = new Thickness(0, 0, 0, 16);
            System.Windows.Automation.AutomationProperties.SetName(Box, "筆記內容");
            Box.PreviewKeyDown += (s, e) =>
            {
                if (e.Key == Key.Enter && Keyboard.Modifiers == ModifierKeys.Control) { e.Handled = true; Send(); }
                else if (e.Key == Key.Escape) { e.Handled = true; owner.HideTop(); }
                else if (e.Key == Key.V && Keyboard.Modifiers == ModifierKeys.Control && PasteImage()) e.Handled = true;
            };
            var pick = TextButton("圖片", false);
            pick.Click += (s, e) =>
            {
                var dialog = new Microsoft.Win32.OpenFileDialog { Multiselect = true, Filter = "圖片|*.jpg;*.jpeg;*.png;*.gif;*.webp;*.bmp" };
                if (dialog.ShowDialog(owner) == true) foreach (var f in dialog.FileNames) AddFile(f);
            };
            var todo = TextButton("待辦", false);
            todo.Click += (s, e) =>
            {
                Box.Text = Note.Todo.IsMatch(Box.Text) ? Note.Todo.Replace(Box.Text, "") : "待辦 " + Box.Text;
                Box.CaretIndex = Box.Text.Length;
                Box.Focus();
            };
            var cancel = TextButton("收起", false);
            cancel.Click += (s, e) => owner.HideTop();
            send.Click += (s, e) => Send();
            var bar = new DockPanel { Margin = new Thickness(0, 8, 0, 0), LastChildFill = false };
            foreach (var b in new[] { pick, todo }) { b.Margin = new Thickness(0, 0, 6, 0); DockPanel.SetDock(b, Dock.Left); bar.Children.Add(b); }
            foreach (var b in new[] { send, cancel }) { b.Margin = new Thickness(6, 0, 0, 0); DockPanel.SetDock(b, Dock.Right); bar.Children.Add(b); }
            Children.Add(Box);
            Children.Add(previews);
            Children.Add(bar);
        }

        bool PasteImage()
        {
            try
            {
                if (Clipboard.ContainsFileDropList()) { foreach (string f in Clipboard.GetFileDropList()) AddFile(f); return true; }
                if (!Clipboard.ContainsImage()) return false;
                Add(Clipboard.GetImage());
                return true;
            }
            catch (COMException) { return false; }
        }

        public void AddFile(string path)
        {
            try { Add(Decode(File.ReadAllBytes(path), 0)); }
            catch (Exception) { owner.Say("無法讀取圖片：" + Path.GetFileName(path)); }
        }

        void Add(BitmapSource source)
        {
            if (images.Count >= 10) { owner.Say("一則最多 10 張圖片"); return; }
            double scale = Math.Min(1, 2000.0 / Math.Max(source.PixelWidth, source.PixelHeight));
            // 剪貼簿圖片的透明值不可靠，先轉成不透明再縮小
            BitmapSource flat = new FormatConvertedBitmap(source, PixelFormats.Bgr24, null, 0);
            if (scale < 1) flat = new TransformedBitmap(flat, new ScaleTransform(scale, scale));
            byte[] bytes = Encode(flat);
            images.Add(bytes);
            var button = new Button { Content = new Image { Source = Decode(bytes, 120), Stretch = Stretch.UniformToFill }, Template = Flat(8), Width = 56, Height = 56, Margin = new Thickness(0, 8, 6, 0), ToolTip = "移除圖片", Cursor = Cursors.Hand };
            button.Clip = new RectangleGeometry(new Rect(0, 0, 56, 56), 8, 8);
            button.Click += (s, e) => { images.Remove(bytes); previews.Children.Remove(button); };
            previews.Children.Add(button);
        }

        async void Send()
        {
            string text = Box.Text.Trim();
            if (text == "" && images.Count == 0 || !send.IsEnabled) return;
            send.IsEnabled = false;
            send.Content = "儲存中";
            try
            {
                await owner.api.Call("add", new Dictionary<string, object>
                {
                    { "id", draftId }, { "text", text }, { "createdAt", DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ") },
                    { "images", images.Select((b, i) => new Dictionary<string, object> { { "key", draftId + "-" + i }, { "mime", "image/jpeg" }, { "data", Convert.ToBase64String(b) } }).ToList() }
                });
                draftId = Guid.NewGuid().ToString("N");
                Box.Clear();
                images.Clear();
                previews.Children.Clear();
                owner.HideTop();
                owner.scroll.ScrollToTop();
                owner.Say(null);
                owner.Sync();
            }
            catch (Exception ex) { owner.Say("沒有存到，內容還在輸入框。" + Explain(ex)); }
            finally { send.IsEnabled = true; send.Content = "記下"; }
        }
    }

    /* ---------- 控制項外觀 ---------- */

    static TextBox Input(bool multiline)
    {
        return new TextBox
        {
            AcceptsReturn = multiline, TextWrapping = multiline ? TextWrapping.Wrap : TextWrapping.NoWrap,
            MinHeight = multiline ? 84 : 36, MaxHeight = 200, MaxLength = 20000, Padding = new Thickness(8), FontSize = 15.5,
            VerticalScrollBarVisibility = multiline ? ScrollBarVisibility.Auto : ScrollBarVisibility.Hidden,
            Background = Field, Foreground = Ink, CaretBrush = Ink, BorderBrush = Line
        };
    }

    static ControlTemplate Flat(double radius)
    {
        var border = new FrameworkElementFactory(typeof(Border), "b");
        border.SetValue(Border.CornerRadiusProperty, new CornerRadius(radius));
        border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
        border.SetValue(Border.BorderThicknessProperty, new Thickness(1.5));
        border.SetValue(Border.BorderBrushProperty, Brushes.Transparent);
        var content = new FrameworkElementFactory(typeof(ContentPresenter));
        content.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
        content.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
        content.SetValue(FrameworkElement.MarginProperty, new TemplateBindingExtension(Control.PaddingProperty));
        border.AppendChild(content);
        var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
        var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
        hover.Setters.Add(new Setter(UIElement.OpacityProperty, 0.82, "b"));
        var focus = new Trigger { Property = UIElement.IsKeyboardFocusedProperty, Value = true };
        focus.Setters.Add(new Setter(Border.BorderBrushProperty, Ink, "b"));
        var off = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
        off.Setters.Add(new Setter(UIElement.OpacityProperty, 0.5, "b"));
        template.Triggers.Add(hover);
        template.Triggers.Add(focus);
        template.Triggers.Add(off);
        return template;
    }

    static Button TextButton(string label, bool primary)
    {
        return new Button
        {
            Content = label, Template = Flat(8), Padding = new Thickness(10, 5, 10, 5), FontSize = 14, Cursor = Cursors.Hand, FocusVisualStyle = null,
            Background = primary ? Solid("#7CC4F5") : Field, Foreground = primary ? Solid("#10202C") : Ink
        };
    }

    static Button RoundButton(string label, string name, RoutedEventHandler click)
    {
        var button = new Button { Content = label, Template = Flat(17), Width = 34, Height = 34, FontSize = 18, Background = Solid("#8F9498"), Foreground = Solid("#1C1E20"), Cursor = Cursors.Hand, ToolTip = name, FocusVisualStyle = null };
        System.Windows.Automation.AutomationProperties.SetName(button, name);
        button.Click += click;
        return button;
    }

    [STAThread]
    static void Main()
    {
        bool first;
        using (new Mutex(true, Store.Dev ? "FlowNotesWidgetDev" : "FlowNotesWidget", out first))
        {
            if (!first) return; // 已經在桌面上
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            new Application().Run(new Widget());
        }
    }
}
