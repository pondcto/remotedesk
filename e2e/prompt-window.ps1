# A window in the middle of the screen for e2e/service.mjs. A click on it asks Windows for administrator rights, for a
# command that does nothing. Its colour is how the test recognises the normal desktop in the picture. Closes by itself.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form -Property @{
  Text = 'RemoteMorrow test'; Size = New-Object Drawing.Size 460, 260; StartPosition = 'CenterScreen'; TopMost = $true
  FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false
}
$button = New-Object Windows.Forms.Button -Property @{ Text = "RemoteMorrow is testing itself.`nPlease don't click or type."; Dock = 'Fill'; Font = New-Object Drawing.Font 'Segoe UI', 14; FlatStyle = 'Flat'; BackColor = [Drawing.Color]::FromArgb(255, 0, 200); ForeColor = 'White' }
$button.Add_Click({
  [Console]::Out.WriteLine('clicked')
  try { Start-Process cmd.exe -ArgumentList '/c exit' -Verb RunAs -WindowStyle Hidden -ErrorAction Stop; [Console]::Out.WriteLine('accepted') }
  catch { [Console]::Out.WriteLine('cancelled') }
  $form.Close()
})
$form.Controls.Add($button)
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = 90000 }
$timer.Add_Tick({ $form.Close() })
$form.Add_Shown({ $form.Activate(); [Console]::Out.WriteLine("shown $($form.Bounds) visible $($form.Visible)"); $timer.Start(); if ($env:RM_REHEARSE) { $form.Close() } })
[void]$form.ShowDialog()
