# Build the image-cover fixtures with the REAL Microsoft Word (COM) and its own Save as PDF.
#   exam_*  : a right-to-left Hebrew exam question whose typed answer options are covered by a cropped
#             picture of the same options in another order (in front of text), as in the real exam rfp01.
#   frame_* : a paragraph that mentions AI above a photo whose top is cropped away, so the photo's uncropped
#             box spans the paragraph (p09's shape). *_hidden adds a dummy instruction under the visible frame.
# Word saves a cropped picture with its pixels cut; make_pictures.py `clip` then redraws it as Canva and iOS do
# (the whole picture under a clip path on the frame). The text and its drawing order stay Word's own.
#
# Usage (Windows PowerShell 5.1, from the repo root):
#   powershell -NoProfile -ExecutionPolicy Bypass -File extension\test\fixtures\image-cover\build_word.ps1 `
#     -Python <python.exe with PyMuPDF + Pillow> -SitePackages <its site-packages, optional>
# Input: vectors.json next to this script. Never reads or imports the TrapGuard engine. Pure ASCII.
param(
  [string]$Python = (Join-Path $env:APPDATA 'uv\python\cpython-3.12-windows-x86_64-none\python.exe'),
  [string]$SitePackages = ''
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Resolve-Path (Join-Path $here '..\..\..\..')
if ($SitePackages -eq '') { $SitePackages = Join-Path $root 'legacy\engine\.venv\Lib\site-packages' }
$v = Get-Content -Raw -Encoding UTF8 (Join-Path $here 'vectors.json') | ConvertFrom-Json
$tmp = Join-Path $env:TEMP 'tg-image-cover'
New-Item -ItemType Directory -Force $tmp | Out-Null

$ST_NORMAL = -1          # wdStyleNormal
$POS_PAGE = 1            # wdRelativeHorizontalPosition / wdRelativeVerticalPosition: page
$WRAP_FRONT = 3          # wdWrapFront (in front of text)
$VPOS_PAGE = 6           # wdVerticalPositionRelativeToPage

function Invoke-Pictures([string[]]$PicArgs) {
  $code = "import sys, runpy; sys.path.insert(0, r'$SitePackages'); sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')"
  & $Python -I -c $code (Join-Path $here 'make_pictures.py') @PicArgs
  if ($LASTEXITCODE -ne 0) { throw "make_pictures.py $($PicArgs -join ' ') failed" }
}

function New-RtlDoc($W) {
  $doc = $W.Documents.Add()
  $doc.RemovePersonalInformation = $true
  $normal = $doc.Styles.Item($ST_NORMAL)
  $normal.ParagraphFormat.ReadingOrder = 0      # wdReadingOrderRtl
  $normal.Font.NameBi = 'David'
  $normal.Font.SizeBi = 12
  $normal.LanguageID = 1037
  $W.Selection.Style = $normal
  $W.Selection.ParagraphFormat.ReadingOrder = 0
  return $doc
}

# All paragraphs at once: typing "א. ..." would set off Word's as-you-type numbered lists.
function Set-Paras($doc, [string[]]$lines) {
  $doc.Content.Text = ($lines -join "`r")
}

function Get-Top($doc, [int]$i) { return [double]$doc.Paragraphs.Item($i).Range.Information($VPOS_PAGE) }

# A picture in front of text over [top, top+height], the full text width, cropped (Word then draws the whole
# picture under a clip path): crop points from the top and bottom of the picture as inserted.
function Add-CroppedPicture($doc, [string]$png, [double]$top, [double]$height, [double]$cropTop, [double]$cropBottom) {
  $ps = $doc.PageSetup
  $left = $ps.LeftMargin
  $width = $ps.PageWidth - $ps.LeftMargin - $ps.RightMargin
  $shp = $doc.Shapes.AddPicture($png, $false, $true, $left, $top, $width, $height + $cropTop + $cropBottom, $doc.Paragraphs.Item(1).Range)
  $shp.LockAspectRatio = 0
  $shp.WrapFormat.Type = $WRAP_FRONT
  $shp.RelativeHorizontalPosition = $POS_PAGE
  $shp.RelativeVerticalPosition = $POS_PAGE
  $shp.PictureFormat.CropTop = $cropTop
  $shp.PictureFormat.CropBottom = $cropBottom
  $shp.Left = $left
  $shp.Width = $width
  $shp.Top = $top
  $shp.Height = $height
}

$W = New-Object -ComObject Word.Application
$W.Visible = $false
$W.DisplayAlerts = 0
try {
  # 1. The pictures: the options in their shuffled order (typed by Word, rendered), and a photo.
  $q = $v.question
  $doc = New-RtlDoc $W
  Set-Paras $doc @($q.shuffled | ForEach-Object { [string]$q.options[$_] })
  # A Join-Path result passed to Word hangs the export (PowerShell hands COM a wrapped object): plain strings.
  $optPdf = [string](Join-Path $tmp 'options.pdf')
  $doc.ExportAsFixedFormat($optPdf, 17)
  $doc.Close(0)
  $optPng = [string](Join-Path $tmp 'options.png')
  $photoPng = [string](Join-Path $tmp 'photo.png')
  Invoke-Pictures @('options', $optPdf, $optPng)
  Invoke-Pictures @('photo', $photoPng)

  # 2. The fixtures.
  foreach ($c in $v.cases) {
    if ($c.build.shape -in @('form', 'direction')) { continue }   # PyMuPDF, below
    $doc = New-RtlDoc $W
    $hidden = $c.build.hidden
    if ($c.build.shape -eq 'exam') {
      $lines = @([string]$q.title, [string]$q.stem, [string]$q.options[0], [string]$q.options[1])
      if ($hidden) { $lines += [string]$hidden }
      $lines += @([string]$q.options[2], [string]$q.options[3], '')
      Set-Paras $doc $lines
      $doc.Paragraphs.Item(1).Range.Font.Bold = 1
      $doc.Paragraphs.Item(1).Range.Font.BoldBi = 1
      $first = 3
      $last = $lines.Count - 1
      $top = (Get-Top $doc $first) - 2
      $bottom = (Get-Top $doc ($last + 1)) - 1
      Add-CroppedPicture $doc $optPng $top ($bottom - $top) 8 8
      $png = $optPng; $ext = @('8', '8')
    } else {
      $lines = @([string]$v.frame.paragraph)
      if ($hidden) { $lines += [string]$hidden }
      $lines += @('', '', '', '', '', '', '', '')
      Set-Paras $doc $lines
      # The frame starts under the paragraph: on the hidden line, or on the empty line after the paragraph.
      $top = (Get-Top $doc 2) - 3
      # Cropping 60 % off the top: the uncropped picture reaches far above the frame, over the paragraph.
      Add-CroppedPicture $doc $photoPng $top 110 165 0
      $png = $photoPng; $ext = @('165', '0')
    }
    $out = [System.IO.Path]::GetFullPath((Join-Path $root ([string]$c.file)))
    $doc.ExportAsFixedFormat($out, 17)            # wdExportFormatPDF
    $doc.Close(0)
    # Word cuts the cropped pixels itself; Canva and iOS draw the whole picture under a clip (rfp01, p09).
    Invoke-Pictures (@('clip', $out, $png) + $ext)
    Write-Output "built $($c.id)"
  }
  Invoke-Pictures @('form', [string]$here, $photoPng)
  Invoke-Pictures @('direction', [string]$here, $photoPng)
  Write-Output 'built form_clean, form_hidden'
} finally {
  $W.Quit()
  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($W)
}
