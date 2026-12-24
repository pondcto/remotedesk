# A dark blue window with a yellow bar running back and forth, for e2e/capture.mjs. Closes by itself after a minute.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form -Property @{
  Text = 'RemoteMorrow capture test'; FormBorderStyle = 'None'; StartPosition = 'Manual'; ShowInTaskbar = $false; TopMost = $true
  Location = New-Object Drawing.Point 60, 60; Size = New-Object Drawing.Size 500, 300; BackColor = [Drawing.Color]::FromArgb(17, 34, 51)
}
$bar = New-Object Windows.Forms.Panel -Property @{ Size = New-Object Drawing.Size 120, 300; BackColor = [Drawing.Color]::FromArgb(255, 204, 0) }
$form.Controls.Add($bar)
$clock = [Diagnostics.Stopwatch]::StartNew()
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = 10 }
$timer.Add_Tick({
  $t = $clock.Elapsed.TotalSeconds
  if ($t -gt 60) { $form.Close() }
  $bar.Left = [int](380 * [Math]::Abs(($t % 2) - 1))
})
$form.Add_Shown({ $timer.Start() })
[void]$form.ShowDialog()
