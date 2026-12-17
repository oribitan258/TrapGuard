# Build the Word reading-order fixtures with the REAL Microsoft Word (COM) and its own Save as PDF,
# the way a lecturer would: a right-to-left Hebrew document, one visible paragraph, and the hidden
# instruction typed in white (white_para / white_inline) or white at 1 pt (white_tiny).
#
# Usage (Windows PowerShell 5.1, from the repo root):
#   powershell -NoProfile -ExecutionPolicy Bypass -File extension\test\fixtures\reading-order\build_word.ps1
# Input: vectors.json next to this script (the typed wording is also the tests' expected text).
# Never reads or imports the TrapGuard engine. Pure ASCII so PS 5.1 parses it.

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Resolve-Path (Join-Path $here '..\..\..\..')
$vectors = Get-Content -Raw -Encoding UTF8 (Join-Path $here 'vectors.json') | ConvertFrom-Json
$cases = @($vectors.cases | Where-Object { $_.build })

$WHITE = 16777215          # RGB(255,255,255) as an OLE colour
$ST_NORMAL = -1            # wdStyleNormal

$W = New-Object -ComObject Word.Application
$W.Visible = $false
$W.DisplayAlerts = 0
try {
  foreach ($c in $cases) {
    $doc = $W.Documents.Add()
    $doc.RemovePersonalInformation = $true
    $normal = $doc.Styles.Item($ST_NORMAL)
    $normal.ParagraphFormat.ReadingOrder = 0      # wdReadingOrderRtl
    $normal.Font.NameBi = 'David'
    $normal.Font.SizeBi = 12
    $normal.LanguageID = 1037
    $sel = $W.Selection
    $sel.Style = $normal
    $sel.ParagraphFormat.ReadingOrder = 0
    $text = [string]$c.texts[0]
    $sel.TypeText([string]$c.build.visible)
    switch ($c.build.method) {
      'white_inline' {
        $sel.Font.Color = $WHITE
        $sel.TypeText(' ' + $text)
        $sel.Font.Reset()
        $sel.TypeParagraph()
      }
      default {
        $sel.TypeParagraph()
        $sel.Font.Color = $WHITE
        if ($c.build.method -eq 'white_tiny') { $sel.Font.Size = 1; $sel.Font.SizeBi = 1 }
        $sel.TypeText($text)
        $sel.TypeParagraph()
        $sel.Font.Reset()
      }
    }
    # Word needs backslashes: a forward-slash path opens a hidden dialog and the export never returns.
    $out = [System.IO.Path]::GetFullPath((Join-Path $root ([string]$c.file)))
    $doc.ExportAsFixedFormat($out, 17)            # wdExportFormatPDF
    $doc.Close(0)
    Write-Output "built $($c.id)"
  }
} finally {
  $W.Quit()
  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($W)
}
