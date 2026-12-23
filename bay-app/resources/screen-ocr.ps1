# Tee24 Bay Kiosk screen reader.
# Persistent worker: reads one command per line on stdin, writes one JSON line per command on stdout.
#   scan            -> capture the primary screen, OCR it, emit { ok, w, h, ms, lines:[{text,x,y,w,h}] }
#   capture         -> same as scan, plus png (base64 PNG of the screen, downscaled to <= 1600 px wide)
#                      used for league scorecard submissions
#   card            -> capture, then read each row of GSPro's scorecard table a second time, number by
#                      number (see "Scorecard rows" below); adds rows:{...} saying what that found.
#                      League score submissions only. scan and capture never do this.
#   card-file PATH  -> card, on a picture file instead of the screen, without the png (bench: bay-app/bench/card-rows)
#   look            -> capture only, no OCR: emit { ok, w, h, ms, thumb } (cheap; play detection)
#   quit            -> exit
# scan and look also return `thumb`: the screen shrunk to 96x54, base64 of the raw
# 24-bit BGR rows. The kiosk compares consecutive thumbs to tell whether anything
# is happening in GSPro (a shot being played) when nobody touches the mouse.
# Uses the Windows built-in OCR engine (Windows.Media.Ocr); no install needed.

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Runtime.WindowsRuntime
# Capture physical pixels (the kiosk PCs run at 125-150% scaling).
Add-Type -Namespace Tee24 -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][Tee24.Dpi]::SetProcessDPIAware()
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
$null = [System.WindowsRuntimeSystemExtensions]

# Helper to await WinRT IAsyncOperation<T> from PowerShell.
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $resultType) {
  $m = $asTaskGeneric.MakeGenericMethod($resultType)
  $task = $m.Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')) }
if (-not $engine) { Write-Output '{"ok":false,"error":"no OCR engine"}'; exit 1 }
$maxDim = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
if ($maxDim -le 0) { $maxDim = 2600 }

function Capture-Screen {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap -ArgumentList ([int]$b.Width), ([int]$b.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $g.Dispose()
  return $bmp
}

function Png-Base64([System.Drawing.Bitmap]$bmp, [int]$maxW) {
  $src = $bmp
  if ($bmp.Width -gt $maxW) {
    $scale = $maxW / $bmp.Width
    $src = New-Object System.Drawing.Bitmap $bmp, ([int]($bmp.Width * $scale)), ([int]($bmp.Height * $scale))
  }
  $ms = New-Object System.IO.MemoryStream
  $src.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $ms.Dispose()
  if ($src -ne $bmp) { $src.Dispose() }
  return $b64
}

$thumbW = 96; $thumbH = 54   # 96 * 3 bytes is a multiple of 4, so rows carry no padding
function Thumb-Base64([System.Drawing.Bitmap]$bmp) {
  $small = New-Object System.Drawing.Bitmap -ArgumentList $thumbW, $thumbH, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($small)
  # HighQualityBilinear averages the source pixels under each cell (plain Bilinear would sample).
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
  $g.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, $thumbW, $thumbH), 0, 0, $bmp.Width, $bmp.Height, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  $d = $small.LockBits((New-Object System.Drawing.Rectangle 0, 0, $thumbW, $thumbH), [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $bytes = New-Object byte[] ($thumbW * $thumbH * 3)
  [System.Runtime.InteropServices.Marshal]::Copy($d.Scan0, $bytes, 0, $bytes.Length)
  $small.UnlockBits($d)
  $small.Dispose()
  return [Convert]::ToBase64String($bytes)
}

function Ocr-Bitmap([System.Drawing.Bitmap]$bmp) {
  # Downscale if larger than the engine allows (rare: >  ~10k px).
  $scale = 1.0
  if ($bmp.Width -gt $maxDim -or $bmp.Height -gt $maxDim) {
    $scale = [Math]::Min($maxDim / $bmp.Width, $maxDim / $bmp.Height)
    $nb = New-Object System.Drawing.Bitmap $bmp, ([int]($bmp.Width * $scale)), ([int]($bmp.Height * $scale))
    $bmp.Dispose(); $bmp = $nb
  }
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $ms.Position = 0
  $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $sb = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $res = Await ($engine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
  $lines = New-Object System.Collections.ArrayList
  foreach ($l in $res.Lines) {
    $x1 = [double]::MaxValue; $y1 = [double]::MaxValue; $x2 = 0.0; $y2 = 0.0
    foreach ($w in $l.Words) {
      $r = $w.BoundingRect
      if ($r.X -lt $x1) { $x1 = $r.X }; if ($r.Y -lt $y1) { $y1 = $r.Y }
      if ($r.X + $r.Width -gt $x2) { $x2 = $r.X + $r.Width }; if ($r.Y + $r.Height -gt $y2) { $y2 = $r.Y + $r.Height }
    }
    # OCR occasionally emits control characters (e.g. BEL) that ConvertTo-Json
    # does not escape and JSON.parse rejects; strip them.
    $text = [regex]::Replace([string]$l.Text, '[\x00-\x1F\x7F]', '')
    [void]$lines.Add([ordered]@{ text = $text; x = [int]($x1 / $scale); y = [int]($y1 / $scale); w = [int](($x2 - $x1) / $scale); h = [int](($y2 - $y1) / $scale) })
  }
  $sb.Dispose(); $ms.Dispose()
  return ,$lines
}

# ---------------------------------------------------------------------------------------------
# Scorecard rows
#
# The engine reads running text well and lone digits badly. On GSPro's scorecard every score sits
# alone in its own bordered cell, so a full-screen pass brings back the bold totals and drops most
# of the single scores ("COLIN ... 39 ... 42 81" and eight of eighteen holes). The card is then not
# a card to the server.
#
# So for the league the table rows are read a second time, each on its own:
#   1. The rows are found from the labels the full pass did read: Hole, Par, Index, Distance give
#      the label column and the row height; the names under them are the player rows.
#   2. A row is cut out and every pixel is compared with its own column's usual colour. Cell fills
#      and cell borders are the usual colour, so they vanish and only the numbers are left.
#   3. The numbers are found as separate blobs of ink and set out again as one tidy line of text,
#      dark on white, evenly spaced, which is what the engine is good at.
#   4. The engine is not steady with such a line: at one size it runs two numbers together, at
#      another it drops one. So the line is drawn at several sizes and spacings, every word the
#      engine returns is matched to the blob it sits on, and a number counts once two drawings
#      read it the same.
#   5. Numbers read this way replace what the full pass had for them, each with its real place
#      on the screen. Anything not settled is left exactly as the full pass had it.
# Any failure here leaves the full pass untouched.
#
# The pixel work is C#, compiled the first time a card is read and not before: a worker that only
# ever scans (every worker, nearly all of the time) starts exactly as it did without this.
# ---------------------------------------------------------------------------------------------
$cardRowsSource = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
namespace Tee24 {
  public class RowInk { public byte[] Ink; public int W; public int H; public int X; public int Y; }
  public class RowStrip { public Bitmap Image; public double[] From; public double[] To; public double Gap; }
  public static class CardRows {
    const int ON = 96;

    // The band x1..x2, y1..y2 of the screen as ink: how far each pixel is from its column's usual colour.
    public static RowInk Clean(Bitmap bmp, int x1, int x2, int y1, int y2) {
      x1 = Math.Max(0, x1); y1 = Math.Max(0, y1); x2 = Math.Min(bmp.Width, x2); y2 = Math.Min(bmp.Height, y2);
      int w = x2 - x1, h = y2 - y1;
      if (w < 8 || h < 6) return null;
      BitmapData d = bmp.LockBits(new Rectangle(x1, y1, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      int stride = d.Stride;
      byte[] px = null;
      try {
        if (stride > 0) { px = new byte[stride * h]; Marshal.Copy(d.Scan0, px, 0, px.Length); }
      } finally { bmp.UnlockBits(d); }
      if (px == null) return null;
      byte[] ink = new byte[w * h];
      byte[] col = new byte[h];
      int[] med = new int[3];
      for (int x = 0; x < w; x++) {
        for (int c = 0; c < 3; c++) {
          for (int y = 0; y < h; y++) col[y] = px[y * stride + x * 3 + c];
          Array.Sort(col);
          med[c] = (col[(h - 1) / 2] + col[h / 2]) / 2;
        }
        for (int y = 0; y < h; y++) {
          int o = y * stride + x * 3;
          int far = Math.Max(Math.Abs(px[o] - med[0]), Math.Max(Math.Abs(px[o + 1] - med[1]), Math.Abs(px[o + 2] - med[2])));
          int v = (int)(far * 2.2);
          ink[y * w + x] = (byte)(v > 255 ? 255 : v);
        }
      }
      // A line of ink across more than half the row is a cell border, not writing.
      for (int y = 0; y < h; y++) {
        int n = 0;
        for (int x = 0; x < w; x++) if (ink[y * w + x] > ON) n++;
        if (n * 2 > w) for (int x = 0; x < w; x++) ink[y * w + x] = 0;
      }
      return new RowInk { Ink = ink, W = w, H = h, X = x1, Y = y1 };
    }

    // The separate numbers of a cleaned row, left to right, as x0,x1,y0,y1 (ends exclusive) each.
    public static int[] Clusters(RowInk r, double lh) {
      int w = r.W, h = r.H; byte[] ink = r.Ink;
      bool[] lit = new bool[w];
      for (int x = 0; x < w; x++) for (int y = 0; y < h; y++) if (ink[y * w + x] > ON) { lit[x] = true; break; }
      int gap = Math.Max(3, (int)Math.Round(lh * 0.4));
      List<int> o = new List<int>();
      int start = -1, end = -1, blank = 0;
      for (int x = 0; x <= w; x++) {
        if (x < w && lit[x]) { if (start < 0) start = x; end = x; blank = 0; }
        else if (start >= 0) {
          blank++;
          if (blank >= gap || x == w) {
            int y0 = -1, y1 = -1, count = 0;
            for (int y = 0; y < h; y++) for (int xx = start; xx <= end; xx++) if (ink[y * w + xx] > ON) { if (y0 < 0) y0 = y; y1 = y; count++; }
            int ch = y1 + 1 - y0;
            // Too short is a speck; nearly the whole band is a stray edge.
            if (y0 >= 0 && ch >= 0.45 * lh && ch <= 0.8 * h && count >= 0.6 * lh) { o.Add(start); o.Add(end + 1); o.Add(y0); o.Add(y1 + 1); }
            start = -1;
          }
        }
      }
      return o.ToArray();
    }

    // The numbers set out as one line: G number-heights apart, drawn T pixels tall.
    // From/To say where each number sits in the picture.
    public static RowStrip Compose(RowInk r, int[] cl, double G, double T) {
      int n = cl.Length / 4;
      if (n == 0) return null;
      int[] hs = new int[n]; int top = int.MaxValue, bot = 0;
      for (int i = 0; i < n; i++) { hs[i] = cl[i * 4 + 3] - cl[i * 4 + 2]; top = Math.Min(top, cl[i * 4 + 2]); bot = Math.Max(bot, cl[i * 4 + 3]); }
      Array.Sort(hs);
      double hc = (hs[(n - 1) / 2] + hs[n / 2]) / 2.0;
      int gap = (int)Math.Round(G * hc), pad = (int)Math.Round(0.75 * hc);
      top = Math.Max(0, top - 1); bot = Math.Min(r.H, bot + 1);
      int[] a = new int[n], b = new int[n];
      int W = pad * 2 + gap * (n - 1), H = (bot - top) + pad * 2;
      for (int i = 0; i < n; i++) { a[i] = Math.Max(0, cl[i * 4] - 1); b[i] = Math.Min(r.W, cl[i * 4 + 1] + 1); W += b[i] - a[i]; }
      double s = T / hc;
      int ow = Math.Max(1, (int)Math.Round(W * s)), oh = Math.Max(1, (int)Math.Round(H * s));
      double[] at0 = new double[n], at1 = new double[n];
      Bitmap src = new Bitmap(W, H, PixelFormat.Format24bppRgb);
      BitmapData d = src.LockBits(new Rectangle(0, 0, W, H), ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
      byte[] px = new byte[d.Stride * H];
      for (int i = 0; i < px.Length; i++) px[i] = 255;
      int x = pad;
      for (int i = 0; i < n; i++) {
        int cw = b[i] - a[i];
        for (int y = top; y < bot; y++) for (int xx = 0; xx < cw; xx++) {
          byte v = (byte)(255 - r.Ink[y * r.W + a[i] + xx]);
          int o = (y - top + pad) * d.Stride + (x + xx) * 3;
          px[o] = v; px[o + 1] = v; px[o + 2] = v;
        }
        at0[i] = x * s; at1[i] = (x + cw) * s; x += cw + gap;
      }
      Marshal.Copy(px, 0, d.Scan0, px.Length);
      src.UnlockBits(d);
      Bitmap dst = new Bitmap(ow, oh, PixelFormat.Format24bppRgb);
      using (Graphics gr = Graphics.FromImage(dst)) {
        gr.Clear(Color.White);
        gr.InterpolationMode = InterpolationMode.HighQualityBicubic;
        gr.PixelOffsetMode = PixelOffsetMode.Half;
        using (ImageAttributes at = new ImageAttributes()) {
          at.SetWrapMode(WrapMode.TileFlipXY);
          gr.DrawImage(src, new Rectangle(0, 0, ow, oh), 0, 0, W, H, GraphicsUnit.Pixel, at);
        }
      }
      src.Dispose();
      return new RowStrip { Image = dst, From = at0, To = at1, Gap = gap * s };
    }
  }
}
'@
$cardRowsState = $null   # $null: not tried yet; '': loaded; anything else: why it did not load
function Load-CardRows {
  if ($null -eq $script:cardRowsState) {
    try { Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $cardRowsSource; $script:cardRowsState = '' }
    catch { $script:cardRowsState = "row reader did not load: $($_.Exception.Message)" }
  }
  return $script:cardRowsState
}

# Sizes (number height in px) and spacings (in number heights) a row is drawn at, best first.
# Measured on the Windows engine: about nine rows in ten read whole at each of the first two;
# closer than 1.2 runs numbers together, wider than 2.6 loses them.
$cardDrawings = @(@(20, 2.0), @(32, 2.0), @(38, 1.2), @(24, 1.2), @(28, 2.0), @(32, 1.2))

function Median($a) {
  $s = @($a | Sort-Object)
  if ($s.Count -eq 0) { return 0.0 }
  $m = [int][Math]::Floor($s.Count / 2)
  if ($s.Count % 2) { return [double]$s[$m] }
  return ([double]$s[$m - 1] + [double]$s[$m]) / 2
}

# The words the engine finds in a small picture, each with its left and right edge.
function Ocr-Words([System.Drawing.Bitmap]$bmp) {
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $ms.Position = 0
  $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $sb = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $res = Await ($engine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
  $words = New-Object System.Collections.ArrayList
  foreach ($l in $res.Lines) {
    foreach ($w in $l.Words) {
      $r = $w.BoundingRect
      [void]$words.Add(@{ t = [string]$w.Text; a = [double]$r.X; b = [double]($r.X + $r.Width) })
    }
  }
  $sb.Dispose(); $ms.Dispose()
  return ,$words
}

# What one word of a row may be: a number, Out/In, or the to-par figure. Anything else is no read.
# A bare 0 is never on a card, and is what the engine's "o o o o" for a row it cannot read turns into.
function Card-Token([string]$t) {
  $t = $t.Trim()
  if ($t -match '^(out|in|tot|total)$') { return $t }
  $n = ($t -creplace '[|lI]', '1') -creplace '[oO]', '0'
  if ($n -match '^\d{1,3}$' -and $n -notmatch '^0+$') { return $n }
  if ($t -match '^[+\-\u2212]\d{1,2}$' -or $t -ceq 'E') { return $t }
  return $null
}

# The value two or more drawings agree on, ahead of every other reading; else $null.
function Card-Settled($votes) {
  $best = $null; $bestN = 0; $nextN = 0
  foreach ($k in $votes.Keys) {
    $c = [int]$votes[$k]
    if ($c -gt $bestN) { $nextN = $bestN; $bestN = $c; $best = $k } elseif ($c -gt $nextN) { $nextN = $c }
  }
  if ($bestN -ge 2 -and $bestN -gt $nextN) { return $best }
  return $null
}

function Read-CardRows([System.Drawing.Bitmap]$bmp, $lines) {
  # The label column and the row height, from the labels of the header rows.
  $labs = @($lines | Where-Object { $_.text.Trim() -match '^(hole|par|index|distance)$' -and $_.h -ge 5 } | Sort-Object { $_.y })
  if ($labs.Count -lt 2) { return $null }
  $lx = Median ($labs | ForEach-Object { $_.x }); $lh = Median ($labs | ForEach-Object { $_.h })
  $labs = @($labs | Where-Object { [Math]::Abs($_.x - $lx) -le 1.5 * $lh })
  if ($labs.Count -lt 2) { return $null }
  $p0 = [double]::MaxValue
  for ($i = 1; $i -lt $labs.Count; $i++) { $d = ($labs[$i].y + $labs[$i].h / 2.0) - ($labs[$i - 1].y + $labs[$i - 1].h / 2.0); if ($d -lt $p0) { $p0 = $d } }
  if ($p0 -lt 1.3 * $lh -or $p0 -gt 5 * $lh) { return $null }
  # A label the full pass missed leaves a gap of two rows; count it as two.
  $span = 0.0; $steps = 0
  for ($i = 1; $i -lt $labs.Count; $i++) { $d = ($labs[$i].y + $labs[$i].h / 2.0) - ($labs[$i - 1].y + $labs[$i - 1].h / 2.0); $span += $d; $steps += [int][Math]::Round($d / $p0) }
  $pitch = $span / $steps

  # Rows to read: Hole and Par, and every name in the label column in the rows under the header.
  $rows = New-Object System.Collections.ArrayList
  foreach ($l in $labs) { if ($l.text.Trim() -match '^hole$') { [void]$rows.Add(@{ line = $l; kind = 'hole' }) } }
  foreach ($l in $labs) { if ($l.text.Trim() -match '^par$') { [void]$rows.Add(@{ line = $l; kind = 'par' }) } }
  $last = $labs[$labs.Count - 1]; $lastCy = $last.y + $last.h / 2.0
  $taken = @{}
  foreach ($l in $lines) {
    $k = ($l.y + $l.h / 2.0 - $lastCy) / $pitch; $slot = [int][Math]::Round($k)
    if ($k -lt 0.6 -or $k -gt 8.4 -or [Math]::Abs($k - $slot) -gt 0.35) { continue }
    if ([Math]::Abs($l.x - $lx) -gt 1.5 * $lh -or $l.text -notmatch '[A-Za-z]' -or $taken.ContainsKey($slot)) { continue }
    $taken[$slot] = $true
    [void]$rows.Add(@{ line = $l; kind = 'player' })
  }
  if ($rows.Count -eq 0) { return $null }

  # The table's right edge: the last thing the full pass read anywhere in these rows.
  $top = $labs[0].y - $pitch / 2; $bot = 0.0
  foreach ($r in $rows) { if ($r.line.y + $r.line.h -gt $bot) { $bot = $r.line.y + $r.line.h } }
  $bot += $pitch / 2; $right = 0.0
  foreach ($l in $lines) { $cy = $l.y + $l.h / 2.0; if ($cy -ge $top -and $cy -le $bot -and ($l.x + $l.w) -gt $right) { $right = $l.x + $l.w } }
  $right = [int][Math]::Min($bmp.Width, $right + $lh)

  $drop = New-Object bool[] $lines.Count
  $added = New-Object System.Collections.ArrayList
  $report = New-Object System.Collections.ArrayList
  $first = $null
  foreach ($row in $rows) {
    $l = $row.line; $cy = $l.y + $l.h / 2.0
    $ink = [Tee24.CardRows]::Clean($bmp, [int]($l.x + $l.w + $lh * 0.5), $right, [int][Math]::Round($cy - $pitch * 0.45), [int][Math]::Round($cy + $pitch * 0.45))
    if ($null -eq $ink) { continue }
    $cl = [Tee24.CardRows]::Clusters($ink, $lh)
    if ($row.kind -eq 'hole' -and $cl.Length -ge 8) {
      # Where the hole columns begin. Whatever a row shows left of that (the icon beside a name) is not a score.
      $gaps = @(); for ($i = 1; $i -lt $cl.Length / 4; $i++) { $gaps += ($cl[$i * 4] - $cl[($i - 1) * 4]) }
      $first = $ink.X + $cl[0] - (Median $gaps) * 0.5
    } elseif ($null -ne $first) {
      $keep = New-Object System.Collections.Generic.List[int]
      for ($i = 0; $i -lt $cl.Length / 4; $i++) { if ($ink.X + $cl[$i * 4 + 1] -gt $first) { for ($j = 0; $j -lt 4; $j++) { $keep.Add($cl[$i * 4 + $j]) } } }
      $cl = $keep.ToArray()
    }
    $n = [int]($cl.Length / 4)
    if ($n -lt 2) { continue }

    $votes = @(); for ($i = 0; $i -lt $n; $i++) { $votes += , @{} }
    $tries = 0
    foreach ($v in $cardDrawings) {
      $strip = [Tee24.CardRows]::Compose($ink, $cl, $v[1], $v[0])
      if ($null -eq $strip) { break }
      $words = $null
      try {
        if ($strip.Image.Width -le $maxDim -and $strip.Image.Height -le $maxDim) { $tries++; $words = Ocr-Words $strip.Image }
      } finally { $strip.Image.Dispose() }
      if ($null -eq $words) { continue }
      foreach ($w in $words) {
        # A word counts for a number only when it sits on that number and no other.
        $hit = -1; $hits = 0
        for ($i = 0; $i -lt $n; $i++) {
          $over = [Math]::Min($w.b, $strip.To[$i]) - [Math]::Max($w.a, $strip.From[$i])
          if ($over -gt 0.3 * ($strip.To[$i] - $strip.From[$i])) { $hits++; $hit = $i }
        }
        if ($hits -ne 1) { continue }
        if ($w.a -lt $strip.From[$hit] - $strip.Gap * 0.45 -or $w.b -gt $strip.To[$hit] + $strip.Gap * 0.45) { continue }
        $t = Card-Token $w.t
        if ($null -eq $t) { continue }
        $votes[$hit][$t] = 1 + [int]$votes[$hit][$t]
      }
      $open = 0; for ($i = 0; $i -lt $n; $i++) { if ($null -eq (Card-Settled $votes[$i])) { $open++ } }
      if ($open -eq 0) { break }
    }

    $value = New-Object object[] $n; $got = 0
    for ($i = 0; $i -lt $n; $i++) { $value[$i] = Card-Settled $votes[$i]; if ($null -ne $value[$i]) { $got++ } }
    # What the full pass had for a number gives way to the second read; a line of the full pass
    # that also covers a number the second read did not settle stays, and keeps its numbers.
    $covered = New-Object bool[] $n
    for ($o = 0; $o -lt $lines.Count; $o++) {
      $ol = $lines[$o]
      if ([object]::ReferenceEquals($ol, $l)) { continue }
      if ([Math]::Abs($ol.y + $ol.h / 2.0 - $cy) -gt $pitch * 0.45) { continue }
      $on = @(); $all = $true
      for ($i = 0; $i -lt $n; $i++) {
        if ([Math]::Min($ol.x + $ol.w, $ink.X + $cl[$i * 4 + 1]) - [Math]::Max($ol.x, $ink.X + $cl[$i * 4]) -gt 0) { $on += $i; if ($null -eq $value[$i]) { $all = $false } }
      }
      if ($on.Count -eq 0) { continue }
      if ($all) { $drop[$o] = $true } else { foreach ($i in $on) { $covered[$i] = $true } }
    }
    # One line per number, at its own place across the row and the row's common height.
    $tops = @(); $bots = @(); for ($i = 0; $i -lt $n; $i++) { $tops += $cl[$i * 4 + 2]; $bots += $cl[$i * 4 + 3] }
    $y = [int]($ink.Y + (Median $tops)); $hh = [int][Math]::Max(1, (Median $bots) - (Median $tops))
    for ($i = 0; $i -lt $n; $i++) {
      if ($null -eq $value[$i] -or $covered[$i]) { continue }
      [void]$added.Add([ordered]@{ text = [string]$value[$i]; x = [int]($ink.X + $cl[$i * 4]); y = $y; w = [int]($cl[$i * 4 + 1] - $cl[$i * 4]); h = $hh })
    }
    [void]$report.Add([ordered]@{ row = [string]$l.text; numbers = $n; read = $got; tries = $tries })
  }

  $out = New-Object System.Collections.ArrayList
  for ($o = 0; $o -lt $lines.Count; $o++) { if (-not $drop[$o]) { [void]$out.Add($lines[$o]) } }
  foreach ($a in $added) { [void]$out.Add($a) }
  return @{ lines = $out; rows = $report }
}

Write-Output '{"ok":true,"ready":true}'
[Console]::Out.Flush()

while ($true) {
  $cmd = [Console]::In.ReadLine()
  if ($null -eq $cmd -or $cmd -eq 'quit') { break }
  $file = $null
  if ($cmd -like 'card-file *') { $file = $cmd.Substring(10).Trim(); $cmd = 'card' }
  if ($cmd -ne 'scan' -and $cmd -ne 'capture' -and $cmd -ne 'look' -and $cmd -ne 'card') { continue }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    if ($null -ne $file) { $bmp = New-Object System.Drawing.Bitmap $file } else { $bmp = Capture-Screen }
    $w = $bmp.Width; $h = $bmp.Height
    # A failed thumb must never cost the scan; the kiosk treats a missing one as "no reading".
    $thumb = $null
    try { $thumb = Thumb-Base64 $bmp } catch { $thumb = $null }
    if ($cmd -eq 'look') {
      $bmp.Dispose()
      $out = [ordered]@{ ok = $true; w = $w; h = $h; ms = $sw.ElapsedMilliseconds }
      if ($null -ne $thumb) { $out.thumb = $thumb }
      Write-Output (ConvertTo-Json $out -Compress -Depth 4)
      [Console]::Out.Flush()
      continue
    }
    $png = $null
    if ($cmd -eq 'capture' -or ($cmd -eq 'card' -and $null -eq $file)) { $png = Png-Base64 $bmp 1600 }
    # Ocr-Bitmap may dispose/replace $bmp when downscaling, so the PNG and thumb are taken first.
    $lines = Ocr-Bitmap $bmp
    $rows = $null
    if ($cmd -eq 'card') {
      # The second read of the table rows. It needs the picture the full pass read, at full size,
      # and whatever goes wrong in it the full pass stands as it is.
      $rows = [ordered]@{ plain = $lines.Count }
      if ($w -gt $maxDim -or $h -gt $maxDim) { $rows.skipped = 'screen larger than the engine reads' }
      else {
        try {
          $why = Load-CardRows
          if ($why) { $rows.skipped = $why }
          else {
            $second = Read-CardRows $bmp $lines
            if ($null -eq $second) { $rows.skipped = 'no scorecard table found' }
            else { $lines = $second.lines; $rows.rows = $second.rows }
          }
        } catch { $rows.skipped = "failed: $($_.Exception.Message)" }
      }
    }
    $bmp.Dispose()
    $out = [ordered]@{ ok = $true; w = $w; h = $h; ms = $sw.ElapsedMilliseconds; lines = $lines }
    if ($null -ne $rows) { $out.rows = $rows }
    if ($null -ne $thumb) { $out.thumb = $thumb }
    if ($null -ne $png) { $out.png = $png }
    Write-Output (ConvertTo-Json $out -Compress -Depth 6)
  } catch {
    Write-Output (ConvertTo-Json ([ordered]@{ ok = $false; error = $_.Exception.Message }) -Compress)
  }
  [Console]::Out.Flush()
}
