# A window that turns from black to white and back at every key the host app writes to the input file, for e2e/latency.mjs.
# Closes by itself after three minutes.
# Scene "still": nothing else happens. "moving": a bar runs beside it. "scrolling": a page of text scrolls over most of the screen.
param([string]$File, [string]$Scene = 'still')
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.IO; using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
public class ScrollingPage : Panel {
  readonly Bitmap page = new Bitmap(1300, 3000); int at;
  public ScrollingPage() {
    DoubleBuffered = true;
    var random = new Random(1);
    using (var g = Graphics.FromImage(page)) using (var font = new Font("Segoe UI", 10)) {
      g.Clear(Color.White);
      for (int y = 0; y < 3000; y += 18) {
        var line = new System.Text.StringBuilder();
        for (int i = 0; i < 28; i++) line.Append((char)('a' + random.Next(26))).Append("lorem ipsum ".Substring(random.Next(6)));
        g.DrawString(line.ToString(), font, random.Next(5) == 0 ? Brushes.Blue : Brushes.Black, 4, y);
      }
    }
  }
  protected override void OnPaint(PaintEventArgs e) { at = (at + 24) % 2000; e.Graphics.DrawImageUnscaled(page, 0, -at); }
}
public class LatencyWindow : Form {
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
  bool light; readonly string file;
  public LatencyWindow(string file, string scene) {
    this.file = file;
    FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; ShowInTaskbar = false; TopMost = true;
    Location = new Point(60, 60); Size = scene == "scrolling" ? new Size(1800, 960) : new Size(scene == "moving" ? 1000 : 500, 300); BackColor = Color.Black;
    if (scene != "still") {
      // Beside the part that is measured, something that never stops changing.
      var scrolling = scene == "scrolling";
      var part = scrolling ? new ScrollingPage { Size = new Size(1300, 960), Left = 500 } : new Panel { Size = new Size(120, 300), Left = 500, BackColor = Color.Orange };
      Controls.Add(part);
      var clock = System.Diagnostics.Stopwatch.StartNew();
      var timer = new System.Windows.Forms.Timer { Interval = 10 };
      timer.Tick += (s, e) => { if (scrolling) part.Invalidate(); else part.Left = 500 + (int)(380 * Math.Abs(clock.Elapsed.TotalSeconds % 2 - 1)); };
      Shown += (s, e) => timer.Start();
    }
    var end = new System.Windows.Forms.Timer { Interval = 180000 };
    end.Tick += (s, e) => Close();
    end.Start();
    Shown += (s, e) => new Thread(Watch) { IsBackground = true }.Start();
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  void Watch() {
    timeBeginPeriod(1);
    while (!File.Exists(file)) Thread.Sleep(1);
    using (var reader = new StreamReader(new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))) {
      reader.ReadToEnd();
      while (true) {
        var text = reader.ReadToEnd();
        if (text.Length == 0) { Thread.Sleep(1); continue; }
        if (!text.Contains("\"down\":true")) continue;
        light = !light;
        Invoke((Action)(() => { BackColor = light ? Color.White : Color.Black; Update(); }));
      }
    }
  }
}
'@
[Windows.Forms.Application]::Run((New-Object LatencyWindow $File, $Scene))
