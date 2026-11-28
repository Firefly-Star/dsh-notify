// dsh-notify desktop helper.
//
// One WinForms process owns a small notification list at the bottom-left of the
// primary screen and a tray icon. A row carries only two facts:
//
//   * which conversation's agent is calling, and
//   * whether it is a question that needs an answer or a proactive notification.
//
// Question text, option labels and notification bodies deliberately do not
// appear in the row. A single `已读` button removes a row; rows never open a
// browser. New rows append to the end of the list and never replace an older
// one. The header is draggable, and an empty list collapses to the tray.
//
// Commands arrive on stdin, one line each:
//
//   show<TAB>id<TAB>kind<TAB>level<TAB>durationMs<TAB>titleB64<TAB>bodyB64<TAB>footerB64<TAB>urlB64<TAB>sound
//   dismiss<TAB>id
//   theme<TAB>light|dark|system
//   quit
//
// `title` is the conversation label. Every text field is base64 so a tab or
// newline in a session title cannot break the protocol. The helper owns no
// persisted state: stdin closing (host died or reloaded) tears the UI down.
//
// Keep the code C# 5: the in-box .NET Framework csc compiles it, with no NuGet,
// no admin, no package identity.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace DshNotify
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static void Main(string[] args)
        {
            try { SetProcessDPIAware(); }
            catch (Exception) { }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            NotifyCenter center = new NotifyCenter();
            string mode = args.Length > 0 ? args[0] : "";
            int ownerPid = 0;
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--owner") int.TryParse(args[i + 1], out ownerPid);
            }

            if (mode == "--demo")
            {
                center.RunDemo();
            }
            else if (mode == "--show")
            {
                center.RunShow(args);
            }
            else if (mode == "--shot")
            {
                center.RunShot(
                    args.Length > 1 ? args[1] : "dsh-notify-shot.png",
                    args.Length > 2 ? args[2] : "system");
            }
            else if (mode == "--collapse-test")
            {
                center.RunCollapseTest();
            }
            else
            {
                center.StartInput();
                if (ownerPid > 0) center.WatchOwner(ownerPid);
            }

            Application.Run(center);
        }
    }

    internal sealed class NotificationItem
    {
        public string Id = "";
        public string Kind = "notify";
        public string Session = "DSH";
        public DateTime At = DateTime.Now;
    }

    internal sealed class CardSpec
    {
        public string Id = "";
        public string Kind = "notify";
        public string Level = "info";
        public int DurationMs = 8000;
        public string Title = "";
        public string Body = "";
        public string Footer = "";
        public string Url = "";
        public bool Sound = true;
    }

    internal sealed class NotifyCenter : ApplicationContext
    {
        private readonly List<NotificationItem> _items = new List<NotificationItem>();
        private readonly Control _marshal = new Control();
        private readonly float _scale;
        private NotificationWindow _window;
        private NotifyIcon _tray;
        private IconFactory _icons;
        private ToolStripMenuItem _showItem;
        private ToolStripMenuItem _readAllItem;
        private bool _disposed;
        private string _theme = "system";
        private bool _dark;
        private System.Windows.Forms.Timer _themeTimer;

        public NotifyCenter()
        {
            using (Graphics g = Graphics.FromHwnd(IntPtr.Zero))
            {
                _scale = g.DpiX / 96f;
            }
            if (_scale < 1f) _scale = 1f;
            IntPtr handle = _marshal.Handle;
            GC.KeepAlive(handle);
            BuildTray();
            SetTheme("system");
        }

        private void BuildTray()
        {
            _icons = new IconFactory();
            _tray = new NotifyIcon();
            _tray.Visible = true;
            _tray.Icon = _icons.Create(0);
            _tray.Text = "DSH 通知";
            _tray.MouseClick += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left && e.Clicks == 1) ToggleWindow();
            };

            ContextMenuStrip menu = new ContextMenuStrip();
            _showItem = new ToolStripMenuItem("显示通知");
            _showItem.Click += delegate { ShowWindow(); };
            _readAllItem = new ToolStripMenuItem("全部已读");
            _readAllItem.Click += delegate { DismissAll(); };
            menu.Items.Add(_showItem);
            menu.Items.Add(_readAllItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出通知助手", null, delegate { ExitThread(); });
            _tray.ContextMenuStrip = menu;
        }

        private void SetTheme(string preference)
        {
            string next = preference == "light" || preference == "dark" ? preference : "system";
            bool dark = next == "dark" || (next == "system" && SystemIsDark());
            _theme = next;
            _dark = dark;
            if (_window != null) _window.ApplyTheme(dark);

            if (next == "system")
            {
                if (_themeTimer == null)
                {
                    _themeTimer = new System.Windows.Forms.Timer();
                    _themeTimer.Interval = 2000;
                    _themeTimer.Tick += delegate
                    {
                        if (_theme != "system") return;
                        bool current = SystemIsDark();
                        if (current == _dark) return;
                        _dark = current;
                        if (_window != null) _window.ApplyTheme(current);
                    };
                }
                _themeTimer.Start();
            }
            else if (_themeTimer != null)
            {
                _themeTimer.Stop();
            }
        }

        private static bool SystemIsDark()
        {
            try
            {
                object value = Registry.GetValue(
                    @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                    "AppsUseLightTheme",
                    1);
                if (value is int) return (int)value == 0;
            }
            catch (Exception) { }
            return false;
        }

        public void StartInput()
        {
            Thread thread = new Thread(InputLoop);
            thread.IsBackground = true;
            thread.Name = "dsh-notify-input";
            thread.Start();
        }

        public void WatchOwner(int pid)
        {
            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            timer.Interval = 2000;
            timer.Tick += delegate
            {
                bool alive = false;
                try
                {
                    Process process = Process.GetProcessById(pid);
                    alive = !process.HasExited;
                }
                catch (Exception)
                {
                    alive = false;
                }
                if (!alive)
                {
                    timer.Stop();
                    timer.Dispose();
                    ExitThread();
                }
            };
            timer.Start();
        }

        private void InputLoop()
        {
            try
            {
                using (Stream stdin = Console.OpenStandardInput())
                using (StreamReader reader = new StreamReader(stdin, new UTF8Encoding(false)))
                {
                    string line;
                    while ((line = reader.ReadLine()) != null) HandleLine(line);
                }
            }
            catch (Exception)
            {
                // A closed pipe is the normal shutdown path.
            }
            Post(delegate { ExitThread(); });
        }

        private void HandleLine(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            string[] parts = line.Split('\t');
            if (parts.Length == 0) return;

            if (parts[0] == "quit")
            {
                Post(delegate { ExitThread(); });
                return;
            }
            if (parts[0] == "dismiss" && parts.Length >= 2)
            {
                string id = parts[1];
                Post(delegate { Dismiss(id); });
                return;
            }
            if (parts[0] == "theme" && parts.Length >= 2)
            {
                string preference = parts[1];
                Post(delegate { SetTheme(preference); });
                return;
            }
            if (parts[0] == "show" && parts.Length >= 10)
            {
                CardSpec spec = new CardSpec();
                spec.Id = parts[1];
                spec.Kind = parts[2];
                spec.Level = parts[3];
                int duration;
                if (!int.TryParse(parts[4], out duration)) duration = 8000;
                spec.DurationMs = duration;
                spec.Title = Decode(parts[5]);
                spec.Body = Decode(parts[6]);
                spec.Footer = Decode(parts[7]);
                spec.Url = Decode(parts[8]);
                spec.Sound = parts[9] == "1";
                Post(delegate { AddFromSpec(spec); });
            }
        }

        private static string Decode(string base64)
        {
            try { return Encoding.UTF8.GetString(Convert.FromBase64String(base64)); }
            catch (Exception) { return ""; }
        }

        private void Post(Action action)
        {
            if (_disposed) return;
            try
            {
                if (_marshal.IsHandleCreated && !_marshal.IsDisposed)
                {
                    _marshal.BeginInvoke(action);
                    return;
                }
            }
            catch (Exception) { }
            action();
        }

        private void AddFromSpec(CardSpec spec)
        {
            NotificationItem item = new NotificationItem();
            item.Id = string.IsNullOrEmpty(spec.Id) ? Guid.NewGuid().ToString("N") : spec.Id;
            item.Kind = string.IsNullOrWhiteSpace(spec.Kind) ? "notify" : spec.Kind.Trim();
            item.Session = string.IsNullOrWhiteSpace(spec.Title) ? "DSH" : spec.Title.Trim();
            item.At = DateTime.Now;
            _items.Add(item);

            EnsureWindow();
            _window.SetItems(_items);
            ShowWindow();
            UpdateTray();
            if (spec.Sound) PlaySound(spec.Level);
        }

        private void PlaySound(string level)
        {
            try
            {
                if (level == "urgent") System.Media.SystemSounds.Hand.Play();
                else if (level == "warning") System.Media.SystemSounds.Exclamation.Play();
                else System.Media.SystemSounds.Asterisk.Play();
            }
            catch (Exception) { }
        }

        private void EnsureWindow()
        {
            if (_window != null) return;
            _window = new NotificationWindow(_scale, _dark, Dismiss, DismissAll, HideWindow);
        }

        public void ShowWindow()
        {
            EnsureWindow();
            _window.SetItems(_items);
            _window.ShowPanel();
            UpdateTray();
        }

        public void HideWindow()
        {
            if (_window != null) _window.HidePanel();
        }

        public void ToggleWindow()
        {
            if (_window != null && _window.Visible) HideWindow();
            else ShowWindow();
        }

        public void Dismiss(string id)
        {
            for (int i = _items.Count - 1; i >= 0; i--)
            {
                if (_items[i].Id == id)
                {
                    _items.RemoveAt(i);
                    break;
                }
            }
            RefreshWindow();
        }

        public void DismissAll()
        {
            _items.Clear();
            RefreshWindow();
        }

        private void RefreshWindow()
        {
            if (_window != null)
            {
                _window.SetItems(_items);
                // The list is a queue of things that need attention. Once the
                // last row is read/ignored, collapse to the tray instead of
                // leaving an empty panel on screen.
                if (_items.Count == 0) _window.HidePanel();
                else _window.ShowPanel();
            }
            UpdateTray();
        }

        private void UpdateTray()
        {
            if (_tray == null || _icons == null) return;
            int count = _items.Count;
            _tray.Icon = _icons.Create(count);
            _tray.Text = count == 0 ? "DSH 通知" : "DSH 通知 · " + count + " 条";
            if (_showItem != null) _showItem.Text = count == 0 ? "显示通知" : "显示通知 (" + count + ")";
            if (_readAllItem != null) _readAllItem.Enabled = count > 0;
        }

        public void RunDemo()
        {
            CardSpec one = new CardSpec();
            one.Id = "demo-1";
            one.Kind = "question";
            one.Title = "dsh-plugins";
            one.Sound = false;

            CardSpec two = new CardSpec();
            two.Id = "demo-2";
            two.Kind = "notify";
            two.Title = "dsh-plugins";

            CardSpec three = new CardSpec();
            three.Id = "demo-3";
            three.Kind = "notify";
            three.Title = "edge-cdp 与 playwright 设计哲学";

            CardSpec four = new CardSpec();
            four.Id = "demo-4";
            four.Kind = "question";
            four.Title = "LearnCANN";

            CardSpec five = new CardSpec();
            five.Id = "demo-5";
            five.Kind = "completed";
            five.Title = "dsh-notify";

            CardSpec six = new CardSpec();
            six.Id = "demo-6";
            six.Kind = "error";
            six.Title = "LearnCANN";

            AddFromSpec(one);
            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            int tick = 0;
            timer.Interval = 1200;
            timer.Tick += delegate
            {
                tick++;
                if (tick == 2) AddFromSpec(two);
                if (tick == 4) AddFromSpec(three);
                if (tick == 6) AddFromSpec(four);
                if (tick == 8) AddFromSpec(five);
                if (tick == 10) AddFromSpec(six);
                if (tick >= 18)
                {
                    timer.Stop();
                    timer.Dispose();
                    ExitThread();
                }
            };
            timer.Start();
        }

        public void RunShot(string path, string theme)
        {
            SetTheme(theme);
            CardSpec spec = new CardSpec();
            spec.Id = "shot-1";
            spec.Kind = "question";
            spec.Title = "dsh-plugins";
            spec.Sound = false;
            AddFromSpec(spec);

            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            timer.Interval = 1500;
            timer.Tick += delegate
            {
                timer.Stop();
                timer.Dispose();
                try
                {
                    Rectangle bounds = Screen.PrimaryScreen.Bounds;
                    using (Bitmap bitmap = new Bitmap(bounds.Width, bounds.Height))
                    using (Graphics graphics = Graphics.FromImage(bitmap))
                    {
                        graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
                        bitmap.Save(path, System.Drawing.Imaging.ImageFormat.Png);
                    }
                }
                catch (Exception) { }
                ExitThread();
            };
            timer.Start();
        }

        /** Test-only: show one row, read it, then assert the panel hid itself. */
        public void RunCollapseTest()
        {
            CardSpec spec = new CardSpec();
            spec.Id = "collapse-1";
            spec.Kind = "notify";
            spec.Title = "dsh-plugins";
            spec.Sound = false;
            AddFromSpec(spec);

            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            int tick = 0;
            timer.Interval = 700;
            timer.Tick += delegate
            {
                tick++;
                if (tick == 1) Dismiss("collapse-1");
                if (tick >= 2)
                {
                    timer.Stop();
                    timer.Dispose();
                    bool hidden = _window == null || !_window.Visible;
                    Environment.ExitCode = hidden ? 0 : 2;
                    ExitThread();
                }
            };
            timer.Start();
        }

        public void RunShow(string[] args)
        {
            CardSpec spec = new CardSpec();
            spec.Id = "show-" + Guid.NewGuid().ToString("N");
            spec.Kind = args.Length > 2 ? args[2] : "question";
            spec.Title = args.Length > 1 ? args[1] : "dsh-plugins";
            SetTheme(args.Length > 3 ? args[3] : "system");
            AddFromSpec(spec);
            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            timer.Interval = 6000;
            timer.Tick += delegate
            {
                timer.Stop();
                timer.Dispose();
                ExitThread();
            };
            timer.Start();
        }

        protected override void Dispose(bool disposing)
        {
            if (!_disposed)
            {
                _disposed = true;
                if (_tray != null)
                {
                    _tray.Visible = false;
                    _tray.Dispose();
                    _tray = null;
                }
                if (_themeTimer != null)
                {
                    _themeTimer.Stop();
                    _themeTimer.Dispose();
                    _themeTimer = null;
                }
                if (_icons != null)
                {
                    _icons.Dispose();
                    _icons = null;
                }
                if (_window != null)
                {
                    try { _window.CloseNow(); }
                    catch (Exception) { }
                    _window = null;
                }
                try { _marshal.Dispose(); }
                catch (Exception) { }
            }
            base.Dispose(disposing);
        }
    }

    internal sealed class NotificationWindow : Form
    {
        private const int WS_EX_NOACTIVATE = 0x08000000;
        private const int WS_EX_TOOLWINDOW = 0x00000080;
        private const int CS_DROPSHADOW = 0x00020000;
        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const uint SWP_SHOWWINDOW = 0x0040;
        private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        private const uint WM_NCLBUTTONDOWN = 0x00A1;
        private static readonly IntPtr HTCAPTION = new IntPtr(2);

        private readonly float _scale;
        private readonly Action<string> _onDismiss;
        private readonly Action _onReadAll;
        private readonly Action _onCollapse;
        private readonly Panel _header;
        private readonly Label _title;
        private readonly Label _count;
        private readonly Label _readAll;
        private readonly Label _collapse;
        private readonly FlowLayoutPanel _list;
        private bool _userMoved;
        private bool _dark;

        public NotificationWindow(float scale, bool dark, Action<string> onDismiss, Action onReadAll, Action onCollapse)
        {
            _scale = scale;
            _dark = dark;
            _onDismiss = onDismiss;
            _onReadAll = onReadAll;
            _onCollapse = onCollapse;

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.White;
            DoubleBuffered = true;
            AutoScaleMode = AutoScaleMode.None;
            Text = "DSH 通知";
            Size = new Size(S(372), S(112));

            _header = new Panel();
            _header.Dock = DockStyle.Top;
            _header.Height = S(46);
            _header.BackColor = Color.White;
            Controls.Add(_header);

            _title = MakeLabel("通知", 10.5f, FontStyle.Bold, Color.FromArgb(17, 24, 39));
            _title.Bounds = new Rectangle(S(16), S(12), S(120), S(22));
            _header.Controls.Add(_title);

            _count = MakeLabel("", 8.5f, FontStyle.Regular, Color.FromArgb(156, 163, 175));
            _count.Bounds = new Rectangle(S(66), S(16), S(50), S(18));
            _header.Controls.Add(_count);

            _readAll = MakeLabel("全部已读", 8.5f, FontStyle.Regular, Color.FromArgb(37, 99, 235));
            _readAll.TextAlign = ContentAlignment.MiddleRight;
            _readAll.Bounds = new Rectangle(S(276), S(12), S(60), S(22));
            _readAll.Cursor = Cursors.Hand;
            _readAll.Click += delegate { if (_onReadAll != null) _onReadAll(); };
            _header.Controls.Add(_readAll);

            _collapse = MakeLabel("—", 12f, FontStyle.Regular, Color.FromArgb(107, 114, 128));
            _collapse.TextAlign = ContentAlignment.MiddleCenter;
            _collapse.Bounds = new Rectangle(S(340), S(10), S(24), S(24));
            _collapse.Cursor = Cursors.Hand;
            _collapse.Click += delegate { if (_onCollapse != null) _onCollapse(); };
            _header.Controls.Add(_collapse);

            AttachDrag(_header);
            AttachDrag(_title);
            AttachDrag(_count);

            _list = new FlowLayoutPanel();
            _list.Dock = DockStyle.Fill;
            _list.FlowDirection = FlowDirection.TopDown;
            _list.WrapContents = false;
            _list.AutoScroll = true;
            _list.BackColor = Color.White;
            _list.Padding = new Padding(S(8), S(2), S(8), S(8));
            Controls.Add(_list);
            _list.BringToFront();

            ApplyTheme(dark);
            ApplyRegion();
        }

        public void ApplyTheme(bool dark)
        {
            _dark = dark;
            Color background = dark ? Color.FromArgb(27, 27, 28) : Color.White;
            Color primary = dark ? Color.FromArgb(245, 246, 247) : Color.FromArgb(17, 24, 39);
            Color secondary = dark ? Color.FromArgb(162, 164, 166) : Color.FromArgb(156, 163, 175);
            Color accent = dark ? Color.FromArgb(96, 165, 250) : Color.FromArgb(37, 99, 235);
            Color muted = dark ? Color.FromArgb(162, 164, 166) : Color.FromArgb(107, 114, 128);

            BackColor = background;
            _header.BackColor = background;
            _list.BackColor = background;
            _title.ForeColor = primary;
            _title.BackColor = background;
            _count.ForeColor = secondary;
            _count.BackColor = background;
            _readAll.ForeColor = accent;
            _readAll.BackColor = background;
            _collapse.ForeColor = muted;
            _collapse.BackColor = background;

            for (int i = 0; i < _list.Controls.Count; i++)
            {
                Control control = _list.Controls[i];
                if (control is NotificationRow)
                {
                    ((NotificationRow)control).ApplyTheme(dark);
                }
                else if (control is Label)
                {
                    control.ForeColor = secondary;
                    control.BackColor = background;
                }
            }
            Invalidate();
        }

        private Label MakeLabel(string text, float size, FontStyle style, Color color)
        {
            Label label = new Label();
            label.Text = text;
            label.Font = new Font("Segoe UI", size, style, GraphicsUnit.Point);
            label.ForeColor = color;
            label.BackColor = Color.White;
            label.AutoSize = false;
            label.UseMnemonic = false;
            label.TextAlign = ContentAlignment.MiddleLeft;
            return label;
        }

        private int S(int value) { return (int)Math.Round(value * _scale); }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
                cp.ClassStyle |= CS_DROPSHADOW;
                return cp;
            }
        }

        public void SetItems(List<NotificationItem> items)
        {
            _list.SuspendLayout();
            while (_list.Controls.Count > 0)
            {
                Control old = _list.Controls[0];
                _list.Controls.RemoveAt(0);
                old.Dispose();
            }

            if (items.Count == 0)
            {
                Label empty = MakeLabel("没有待处理的通知", 9f, FontStyle.Regular, _dark ? Color.FromArgb(162, 164, 166) : Color.FromArgb(156, 163, 175));
                empty.BackColor = _dark ? Color.FromArgb(27, 27, 28) : Color.White;
                empty.TextAlign = ContentAlignment.MiddleCenter;
                empty.Width = S(340);
                empty.Height = S(58);
                _list.Controls.Add(empty);
            }
            else
            {
                for (int i = 0; i < items.Count; i++)
                {
                    NotificationRow row = new NotificationRow(items[i], _scale, _dark, _onDismiss);
                    row.Width = S(340);
                    _list.Controls.Add(row);
                }
            }

            _title.Text = "通知";
            _count.Text = items.Count == 0 ? "" : items.Count + " 条";
            _readAll.Visible = items.Count > 0;

            int rowsHeight = Math.Min(items.Count, 7) * S(56);
            int height = S(48) + Math.Max(S(62), rowsHeight + S(8));
            if (height > S(420)) height = S(420);
            if (Height != height) Height = height;

            _list.ResumeLayout();
            LayoutRows();
            ApplyRegion();
            PositionBottomLeft();

            _list.PerformLayout();
            if (items.Count > 0 && _list.Controls.Count > 0)
            {
                Control last = _list.Controls[_list.Controls.Count - 1];
                _list.ScrollControlIntoView(last);
            }
        }

        private void LayoutRows()
        {
            int width = _list.ClientSize.Width - S(20);
            if (width < S(200)) width = S(300);
            for (int i = 0; i < _list.Controls.Count; i++)
            {
                if (_list.Controls[i] is NotificationRow) _list.Controls[i].Width = width;
            }
        }

        public void ShowPanel()
        {
            PositionBottomLeft();
            if (!Visible) Show();
            // TopMost alone is applied on activation; this window never activates
            // (WS_EX_NOACTIVATE), so put it at the top of the topmost band explicitly.
            SetWindowPos(Handle, HWND_TOPMOST, 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }

        public void HidePanel()
        {
            if (Visible) Hide();
        }

        public void CloseNow()
        {
            try { Hide(); }
            catch (Exception) { }
            Dispose();
        }

        private void PositionBottomLeft()
        {
            if (_userMoved) { ClampToScreen(); return; }
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            Left = wa.Left + S(16);
            Top = wa.Bottom - Height - S(16);
        }

        private void ClampToScreen()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            int margin = S(8);
            if (Left + Width > wa.Right - margin) Left = wa.Right - Width - margin;
            if (Left < wa.Left + margin) Left = wa.Left + margin;
            if (Top + Height > wa.Bottom - margin) Top = wa.Bottom - Height - margin;
            if (Top < wa.Top + margin) Top = wa.Top + margin;
        }

        private void AttachDrag(Control control)
        {
            control.Cursor = Cursors.SizeAll;
            control.MouseDown += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                ReleaseCapture();
                SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, IntPtr.Zero);
                _userMoved = true;
                ClampToScreen();
            };
        }

        private void ApplyRegion()
        {
            using (GraphicsPath path = RoundRect(new Rectangle(0, 0, Width, Height), S(12)))
            {
                Region old = Region;
                Region = new Region(path);
                if (old != null) old.Dispose();
            }
        }

        private static GraphicsPath RoundRect(Rectangle bounds, int radius)
        {
            int d = radius * 2;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (Pen pen = new Pen(_dark ? Color.FromArgb(53, 54, 56) : Color.FromArgb(229, 231, 235)))
            {
                e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
                e.Graphics.DrawLine(pen, S(1), _header.Bottom, Width - S(1), _header.Bottom);
            }
        }
    }

    internal sealed class NotificationRow : Panel
    {
        private readonly float _scale;
        private readonly string _id;
        private readonly Label _session;
        private readonly Label _meta;
        private readonly Label _read;
        private readonly Panel _glyph;
        private bool _hover;
        private bool _dark;

        public NotificationRow(NotificationItem item, float scale, bool dark, Action<string> onDismiss)
        {
            _scale = scale;
            _id = item.Id;
            _dark = dark;
            Height = S(54);
            Width = S(340);
            BackColor = Color.White;
            Cursor = Cursors.Default;
            Margin = new Padding(0, 0, 0, S(2));

            _glyph = new Panel();
            _glyph.Bounds = new Rectangle(S(10), S(12), S(30), S(30));
            _glyph.BackColor = Color.White;
            _glyph.Paint += delegate(object sender, PaintEventArgs e) { PaintGlyph(e.Graphics, item.Kind); };
            Controls.Add(_glyph);

            _session = new Label();
            _session.Text = item.Session;
            _session.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold, GraphicsUnit.Point);
            _session.ForeColor = Color.FromArgb(17, 24, 39);
            _session.BackColor = Color.White;
            _session.AutoSize = false;
            _session.UseMnemonic = false;
            _session.AutoEllipsis = true;
            _session.TextAlign = ContentAlignment.MiddleLeft;
            _session.Bounds = new Rectangle(S(50), S(7), S(230), S(22));
            Controls.Add(_session);

            _meta = new Label();
            _meta.Text = KindLabel(item.Kind) + " · " + item.At.ToString("HH:mm");
            _meta.Font = new Font("Segoe UI", 8.25f, FontStyle.Regular, GraphicsUnit.Point);
            _meta.ForeColor = Color.FromArgb(107, 114, 128);
            _meta.BackColor = Color.White;
            _meta.AutoSize = false;
            _meta.UseMnemonic = false;
            _meta.AutoEllipsis = true;
            _meta.TextAlign = ContentAlignment.MiddleLeft;
            _meta.Bounds = new Rectangle(S(50), S(29), S(230), S(18));
            Controls.Add(_meta);

            _read = new Label();
            _read.Text = "已读";
            _read.Font = new Font("Segoe UI", 8.5f, FontStyle.Regular, GraphicsUnit.Point);
            _read.ForeColor = Color.FromArgb(37, 99, 235);
            _read.BackColor = Color.White;
            _read.AutoSize = false;
            _read.UseMnemonic = false;
            _read.TextAlign = ContentAlignment.MiddleCenter;
            _read.Cursor = Cursors.Hand;
            _read.Click += delegate
            {
                if (onDismiss == null) return;
                // Dismiss rebuilds the list, which disposes this row. Queue it so
                // the control is not torn down inside its own Click handler.
                Form owner = FindForm();
                if (owner != null && owner.IsHandleCreated)
                {
                    owner.BeginInvoke((MethodInvoker)delegate { onDismiss(_id); });
                }
                else
                {
                    onDismiss(_id);
                }
            };
            _read.MouseEnter += delegate
            {
                _read.BackColor = _dark ? Color.FromArgb(30, 58, 95) : Color.FromArgb(239, 246, 255);
            };
            _read.MouseLeave += delegate { _read.BackColor = BackColor; };
            Controls.Add(_read);

            Resize += delegate { PlaceActions(); };
            PlaceActions();

            AttachHover(this);
            AttachHover(_glyph);
            AttachHover(_session);
            AttachHover(_meta);

            ApplyTheme(dark);
        }

        public void ApplyTheme(bool dark)
        {
            _dark = dark;
            Color background = dark ? Color.FromArgb(27, 27, 28) : Color.White;
            Color primary = dark ? Color.FromArgb(245, 246, 247) : Color.FromArgb(17, 24, 39);
            Color secondary = dark ? Color.FromArgb(162, 164, 166) : Color.FromArgb(107, 114, 128);
            Color accent = dark ? Color.FromArgb(96, 165, 250) : Color.FromArgb(37, 99, 235);

            BackColor = background;
            _session.ForeColor = primary;
            _session.BackColor = background;
            _meta.ForeColor = secondary;
            _meta.BackColor = background;
            _glyph.BackColor = background;
            _read.ForeColor = accent;
            _read.BackColor = background;
            Invalidate();
        }

        private int S(int value) { return (int)Math.Round(value * _scale); }

        private void PlaceActions()
        {
            _read.Bounds = new Rectangle(Width - S(56), S(14), S(46), S(26));
            _session.Width = Math.Max(S(100), Width - S(118));
            _meta.Width = Math.Max(S(100), Width - S(118));
        }

        private static string KindLabel(string kind)
        {
            switch (kind)
            {
                case "question": return "需要你回答";
                case "notify": return "agent 通知";
                case "completed": return "任务完成";
                case "error": return "任务失败";
                case "aborted": return "已中断";
                case "blocked": return "被阻塞";
                case "max-tokens": return "达到输出上限";
                case "interrupted": return "异常中断";
                default: return "通知";
            }
        }

        private static string KindMark(string kind)
        {
            switch (kind)
            {
                case "question": return "?";
                case "completed": return "✓";
                case "error": return "!";
                case "aborted": return "×";
                case "blocked": return "!";
                case "max-tokens": return "!";
                case "interrupted": return "!";
                default: return "i";
            }
        }

        private void PaintGlyph(Graphics g, string kind)
        {
            // This paints the 30x30 glyph panel, not the whole row; using the
            // row's Width/Height here clips the circle into a quarter moon.
            int width = _glyph.Width;
            int height = _glyph.Height;
            g.SmoothingMode = SmoothingMode.AntiAlias;

            Color fill;
            Color ink;
            switch (kind)
            {
                case "completed":
                    fill = _dark ? Color.FromArgb(11, 59, 46) : Color.FromArgb(209, 250, 229);
                    ink = _dark ? Color.FromArgb(110, 231, 183) : Color.FromArgb(4, 120, 87);
                    break;
                case "error":
                    fill = _dark ? Color.FromArgb(59, 21, 23) : Color.FromArgb(254, 226, 226);
                    ink = _dark ? Color.FromArgb(252, 165, 165) : Color.FromArgb(185, 28, 28);
                    break;
                case "aborted":
                    fill = _dark ? Color.FromArgb(44, 44, 46) : Color.FromArgb(243, 244, 246);
                    ink = _dark ? Color.FromArgb(162, 164, 166) : Color.FromArgb(107, 114, 128);
                    break;
                case "notify":
                    fill = _dark ? Color.FromArgb(30, 58, 95) : Color.FromArgb(219, 234, 254);
                    ink = _dark ? Color.FromArgb(147, 197, 253) : Color.FromArgb(29, 78, 216);
                    break;
                default:
                    fill = _dark ? Color.FromArgb(59, 47, 20) : Color.FromArgb(254, 243, 199);
                    ink = _dark ? Color.FromArgb(251, 191, 36) : Color.FromArgb(180, 83, 9);
                    break;
            }

            using (Brush brush = new SolidBrush(fill))
            {
                g.FillEllipse(brush, 1, 1, width - 3, height - 3);
            }
            using (Brush brush = new SolidBrush(ink))
            using (Font font = new Font("Segoe UI", 11f, FontStyle.Bold, GraphicsUnit.Point))
            {
                string mark = KindMark(kind);
                SizeF size = g.MeasureString(mark, font);
                g.DrawString(mark, font, brush, (width - size.Width) / 2f, (height - size.Height) / 2f - 1);
            }
        }

        private void AttachHover(Control control)
        {
            control.MouseEnter += delegate { SetHover(true); };
            control.MouseLeave += delegate { SetHover(false); };
        }

        private void SetHover(bool hover)
        {
            if (_hover == hover) return;
            _hover = hover;
            Color back = _dark ? Color.FromArgb(35, 35, 36) : Color.FromArgb(249, 250, 251);
            if (!hover) back = _dark ? Color.FromArgb(27, 27, 28) : Color.White;
            BackColor = back;
            _session.BackColor = back;
            _meta.BackColor = back;
            _glyph.BackColor = back;
            _read.BackColor = back;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (Pen pen = new Pen(_dark ? Color.FromArgb(44, 44, 46) : Color.FromArgb(243, 244, 246)))
            {
                e.Graphics.DrawLine(pen, S(50), Height - 1, Width - S(10), Height - 1);
            }
        }
    }

    internal sealed class IconFactory : IDisposable
    {
        [DllImport("user32.dll")]
        private static extern bool DestroyIcon(IntPtr handle);

        private readonly List<Icon> _icons = new List<Icon>();
        private readonly List<IntPtr> _handles = new List<IntPtr>();
        private bool _disposed;

        public Icon Create(int count)
        {
            Bitmap bitmap = new Bitmap(32, 32);
            using (Graphics g = Graphics.FromImage(bitmap))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                using (Brush blue = new SolidBrush(Color.FromArgb(37, 99, 235)))
                {
                    g.FillEllipse(blue, 1, 1, 30, 30);
                }
                using (Brush white = new SolidBrush(Color.White))
                {
                    g.FillEllipse(white, 9, 8, 14, 14);
                    g.FillRectangle(white, 9, 15, 14, 5);
                    g.FillRectangle(white, 7, 20, 18, 2);
                    g.FillEllipse(white, 13, 23, 6, 5);
                }
                if (count > 0)
                {
                    using (Brush red = new SolidBrush(Color.FromArgb(239, 68, 68)))
                    {
                        g.FillEllipse(red, 18, 18, 13, 13);
                    }
                    using (Brush white = new SolidBrush(Color.White))
                    using (Font font = new Font("Segoe UI", 7f, FontStyle.Bold, GraphicsUnit.Pixel))
                    {
                        string text = count > 9 ? "9+" : count.ToString();
                        SizeF size = g.MeasureString(text, font);
                        g.DrawString(text, font, white, 24.5f - size.Width / 2f, 24.5f - size.Height / 2f);
                    }
                }
            }

            IntPtr handle = bitmap.GetHicon();
            bitmap.Dispose();
            Icon icon = Icon.FromHandle(handle);
            _icons.Add(icon);
            _handles.Add(handle);
            return icon;
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            for (int i = _handles.Count - 1; i >= 0; i--)
            {
                try { DestroyIcon(_handles[i]); }
                catch (Exception) { }
            }
            for (int i = _icons.Count - 1; i >= 0; i--)
            {
                try { _icons[i].Dispose(); }
                catch (Exception) { }
            }
            _handles.Clear();
            _icons.Clear();
        }
    }
}
