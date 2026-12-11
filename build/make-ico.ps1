Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'
$srcPath = 'E:\Projects\smx-hall\build\icon-b-v2.png'
$icoPath = 'E:\Projects\smx-hall\build\icon.ico'
$sizes = 16,20,24,32,40,48,64,96,128,256

$src = [System.Drawing.Bitmap]::FromFile($srcPath)
$blobs = @()
foreach ($size in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($src, (New-Object System.Drawing.Rectangle 0,0,$size,$size))
  $g.Dispose()

  if ($size -ge 256) {
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $blobs += ,($ms.ToArray()); $ms.Dispose(); $bmp.Dispose(); continue
  }

  $rect = New-Object System.Drawing.Rectangle 0,0,$size,$size
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $stride = $data.Stride
  $buf = New-Object byte[] ($stride * $size)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $buf, 0, $buf.Length)
  $bmp.UnlockBits($data)

  $maskRow = [math]::Floor(($size + 31) / 32) * 4
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter $ms
  $bw.Write([int]40); $bw.Write([int]$size); $bw.Write([int]($size*2))
  $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([int]0); $bw.Write([int]($size*$size*4)); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0)
  for ($y = $size - 1; $y -ge 0; $y--) { $bw.Write($buf, $y * $stride, $size * 4) }
  for ($y = $size - 1; $y -ge 0; $y--) {
    for ($x = 0; $x -lt $maskRow; $x++) {
      $b = 0
      for ($bit = 0; $bit -lt 8; $bit++) {
        $px = $x * 8 + $bit
        if ($px -lt $size -and $buf[$y * $stride + $px * 4 + 3] -eq 0) { $b = $b -bor (0x80 -shr $bit) }
      }
      $bw.Write([byte]$b)
    }
  }
  $bw.Flush(); $blobs += ,($ms.ToArray()); $bw.Dispose(); $ms.Dispose(); $bmp.Dispose()
}
$src.Dispose()

$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter $fs
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]
  $bw.Write([byte]$(if ($s -ge 256) { 0 } else { $s }))
  $bw.Write([byte]$(if ($s -ge 256) { 0 } else { $s }))
  $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([int]$blobs[$i].Length); $bw.Write([int]$offset)
  $offset += $blobs[$i].Length
}
foreach ($b in $blobs) { $bw.Write($b) }
$bw.Flush(); $bw.Dispose(); $fs.Close()
"ico bytes: " + (Get-Item $icoPath).Length

# 小尺寸预览：32 / 24 / 16 贴在深色条上
$p = New-Object System.Drawing.Bitmap 140,40
$pg = [System.Drawing.Graphics]::FromImage($p)
$pg.Clear([System.Drawing.Color]::FromArgb(30,30,34))
$pg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$s2 = [System.Drawing.Bitmap]::FromFile($srcPath)
$pg.DrawImage($s2, 4, 4, 32, 32); $pg.DrawImage($s2, 44, 8, 24, 24); $pg.DrawImage($s2, 76, 12, 16, 16)
$pg.Dispose(); $s2.Dispose()
$p.Save('E:\Projects\smx-hall\build\icon-preview.png', [System.Drawing.Imaging.ImageFormat]::Png); $p.Dispose()
'done'

