# 把游戏里"文字烤进图片"的按钮/面板重画成中文（保留原图标与配色）
#
# 做法：不整张重画，而是
#   1) 用背景色把原文（英文）所在的那块区域涂掉；
#   2) 在原位置、用原字号/原颜色、微软雅黑粗体写上中文；
#   3) 图标（▶ / ↻ 等）保持原样不动。
# 这样圆角、边框、投影、渐变底色一行代码都不用重做，也不会跑风格。
#
# 用法：pwsh -NoProfile -File D:\ZFSNwebsite\tools\redraw-game-buttons.ps1 -Apply
#   不加 -Apply 只做试运行（打印会改哪些、跳过哪些）。
# 备份：原图按哈希存到 D:\ZFSNwebsite\.asset-backups\gamehub-buttons\

param([switch]$Apply)

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;

public class BtnFix
{
    public class Result { public bool Ok; public string Msg; public Rectangle TextBox; public bool HasIcon; }

    static bool IsFg(byte b, byte g, byte r, byte a, bool transparentBg, int br, int bgc, int bb)
    {
        if (a < 100) return false;
        if (transparentBg) return true;
        return Math.Abs(r - br) + Math.Abs(g - bgc) + Math.Abs(b - bb) > 120;
    }

    public static Result Redraw(string srcPath, string zhText, string outPath)
    {
        var res = new Result();
        using (var src = new Bitmap(srcPath))
        {
            int w = src.Width, h = src.Height;
            var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            using (var gg = Graphics.FromImage(bmp)) gg.DrawImage(src, 0, 0, w, h);

            var rect = new Rectangle(0, 0, w, h);
            var data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
            int stride = data.Stride;
            var buf = new byte[stride * h];
            Marshal.Copy(data.Scan0, buf, 0, buf.Length);

            Func<int,int,int> A = (x,y) => buf[y*stride + x*4 + 3];
            Func<int,int,int> R = (x,y) => buf[y*stride + x*4 + 2];
            Func<int,int,int> G = (x,y) => buf[y*stride + x*4 + 1];
            Func<int,int,int> B = (x,y) => buf[y*stride + x*4 + 0];

            // 背景色：取四角里不透明的像素平均
            bool transparentBg = true;
            long sr = 0, sg = 0, sb = 0; int n = 0;
            int[] cx = { 0, w - 1, 0, w - 1 }, cy = { 0, 0, h - 1, h - 1 };
            for (int i = 0; i < 4; i++)
            {
                int x = cx[i], y = cy[i];
                if (A(x, y) > 200) { transparentBg = false; sr += R(x, y); sg += G(x, y); sb += B(x, y); n++; }
            }
            int br = n > 0 ? (int)(sr / n) : 255, bg = n > 0 ? (int)(sg / n) : 255, bb = n > 0 ? (int)(sb / n) : 255;

            // 列投影，找文字块（和图标分开）
            int[] col = new int[w];
            int minY = h, maxY = -1;
            for (int x = 0; x < w; x++)
            {
                for (int y = 0; y < h; y++)
                {
                    if (IsFg(B(x,y), G(x,y), R(x,y), A(x,y), transparentBg, br, bg, bb))
                    { col[x]++; if (y < minY) minY = y; if (y > maxY) maxY = y; }
                }
            }
            int sum = 0; for (int x = 0; x < w; x++) sum += col[x];
            if (sum < 40) { bmp.UnlockBits(data); res.Ok = false; res.Msg = "没有可识别的文字"; return res; }

            // 找连续的文字列簇
            var clusters = new List<int[]>();
            int start = -1, gap = 0;
            for (int x = 0; x < w; x++)
            {
                if (col[x] > 0) { if (start < 0) start = x; gap = 0; }
                else if (start >= 0)
                {
                    gap++;
                    if (gap > h * 0.22) { clusters.Add(new int[] { start, x - gap }); start = -1; gap = 0; }
                }
            }
            if (start >= 0) clusters.Add(new int[] { start, w - 1 - gap });

            int tx0, tx1;
            if (clusters.Count >= 2 && (clusters[0][1] - clusters[0][0]) < h * 1.6)
            {
                // 第一簇是图标（▶ / ↻），文字从第二簇开始
                res.HasIcon = true;
                tx0 = clusters[1][0]; tx1 = clusters[clusters.Count - 1][1];
            }
            else { tx0 = clusters[0][0]; tx1 = clusters[clusters.Count - 1][1]; }

            // 文字区的上下边界
            int ty0 = h, ty1 = 0;
            for (int x = tx0; x <= tx1; x++)
                for (int y = 0; y < h; y++)
                    if (IsFg(B(x,y), G(x,y), R(x,y), A(x,y), transparentBg, br, bg, bb))
                    { if (y < ty0) ty0 = y; if (y > ty1) ty1 = y; }
            if (ty1 <= ty0) { bmp.UnlockBits(data); res.Ok = false; res.Msg = "文字区为空"; return res; }

            var textBox = Rectangle.FromLTRB(tx0, ty0, tx1 + 1, ty1 + 1);
            res.TextBox = textBox;

            // 原文字颜色（文字块里最常见的深色 / 亮色）
            int tr = 0, tg = 0, tb = 0, tn = 0;
            for (int x = tx0; x <= tx1; x += 2)
                for (int y = ty0; y <= ty1; y += 2)
                    if (IsFg(B(x,y), G(x,y), R(x,y), A(x,y), transparentBg, br, bg, bb))
                    { tr += R(x,y); tg += G(x,y); tb += B(x,y); tn++; }
            if (tn > 0) { tr /= tn; tg /= tn; tb /= tn; }
            else { tr = transparentBg ? 0 : (br > 128 ? 0 : 255); tg = tr; tb = tr; }

            // 涂掉原文
            Marshal.Copy(buf, 0, data.Scan0, buf.Length);
            bmp.UnlockBits(data);
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                if (transparentBg)
                {
                    var clear = new Rectangle(Math.Max(0, textBox.Left - 3), Math.Max(0, textBox.Top - 3),
                                              textBox.Width + 6, textBox.Height + 6);
                    var old = g.CompositingMode; g.CompositingMode = CompositingMode.SourceCopy;
                    using (var b = new SolidBrush(Color.Transparent)) g.FillRectangle(b, clear);
                    g.CompositingMode = old;
                }
                else
                {
                    using (var b = new SolidBrush(Color.FromArgb(255, br, bg, bb)))
                        g.FillRectangle(b, new Rectangle(Math.Max(0, textBox.Left - 3), Math.Max(0, textBox.Top - 3),
                                                         textBox.Width + 6, textBox.Height + 6));
                }

                // 写中文：字号按原文字高度推，宽度超出就缩
                float size = textBox.Height * 1.34f;
                Font font = null;
                SizeF measure;
                for (int i = 0; i < 40; i++)
                {
                    font = new Font("Microsoft YaHei", size, FontStyle.Bold, GraphicsUnit.Pixel);
                    measure = g.MeasureString(zhText, font, int.MaxValue, StringFormat.GenericTypographic);
                    if (measure.Width <= textBox.Width + 6 || size < 8) break;
                    font.Dispose(); size *= 0.94f;
                }
                using (font)
                using (var fg = new SolidBrush(Color.FromArgb(255, tr, tg, tb)))
                using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                {
                    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    g.DrawString(zhText, font, fg, new RectangleF(textBox.Left - 2, textBox.Top, textBox.Width + 4, textBox.Height), sf);
                }
            }
            bmp.Save(outPath, ImageFormat.Png);
            bmp.Dispose();
            res.Ok = true;
            res.Msg = string.Format("文字框 {0}x{1} @ {2},{3} 图标={4}", textBox.Width, textBox.Height, textBox.Left, textBox.Top, res.HasIcon);
            return res;
        }
    }
}
'@

$root = Join-Path $PSScriptRoot '..\gamehub\games'
$backup = 'D:\ZFSNwebsite\.asset-backups\gamehub-buttons'
if (-not (Test-Path $root)) { Write-Error "找不到 gamehub 目录：$root"; exit 1 }
if (-not (Test-Path $backup)) { New-Item -ItemType Directory -Path $backup -Force | Out-Null }

# 文件名 → 中文文案（图标保持原样）
function Get-ZhText([string]$base) {
    if ($base -match '^(lvl_replay|replay|replay_button|replay_button_big|replay_level)') { return '重玩' }
    if ($base -match '^(next|nextbtn|next_button)') { return '下一关' }
    if ($base -match '^lvlbox') { return '关卡完成' }
    if ($base -match '^level_complete') { return '过关' }
    if ($base -match '^restart') { return '重新开始' }
    if ($base -match '^htpbox') { return '玩法说明' }
    if ($base -match '^winbg') { return '你赢了' }
    if ($base -match '^(playbtn|playbtn1|playbtnbg|play_game|play_game_portrait|play_game_landscape|play_button)') { return '开始游戏' }
    return $null
}

$files = Get-ChildItem -Path $root -Recurse -File -Include *.png |
    Where-Object { (Get-ZhText $_.BaseName) -ne $null -and $_.Length -lt 400kb }

$groups = $files | ForEach-Object {
    [pscustomobject]@{ Path = $_.FullName; Name = $_.Name; Base = $_.BaseName; Len = $_.Length; Hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash }
} | Group-Object Hash

Write-Output "候选图片：$($files.Count) 张，去重后需要重画 $($groups.Count) 张"

$done = 0; $skip = 0
foreach ($g in $groups) {
    $sample = $g.Group[0]
    $zh = Get-ZhText $sample.Base
    if (-not $zh) { $skip += $g.Count; continue }

    $backupFile = Join-Path $backup ("{0}_{1}" -f $g.Name.Substring(0, 8), $sample.Name)
    $r = [BtnFix]::Redraw($sample.Path, $zh, $backupFile)

    if (-not $r.Ok) {
        Write-Output ("跳过 {0}（{1}）：{2}" -f $sample.Name, $zh, $r.Msg)
        $skip += $g.Count
        continue
    }
    Write-Output ("重画 {0} → 「{1}」 ×{2}  {3}" -f $sample.Name, $zh, $g.Count, $r.Msg)

    if ($Apply) {
        foreach ($f in $g.Group) { Copy-Item -LiteralPath $backupFile -Destination $f.Path -Force }
    }
    $done++
}

Write-Output ("处理图片组：{0}；涉及文件：{1}；跳过：{2}" -f $done, ($groups | Where-Object { $done -gt 0 } | Measure-Object).Count, $skip)
if (-not $Apply) { Write-Output '（试运行，未改动任何文件；加 -Apply 才真正覆盖）' }
