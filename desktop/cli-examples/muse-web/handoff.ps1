param([ValidateSet('check', 'handoff')][string]$Mode = 'handoff')
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Get-MuseLaunch([string]$shortcut) {
    if (-not [IO.Path]::IsPathRooted($shortcut) -or [IO.Path]::GetExtension($shortcut) -ine '.lnk' -or -not [IO.File]::Exists($shortcut)) {
        throw '未找到 Muse 的 Windows 快捷方式。'
    }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($shortcut)
    $program = $link.TargetPath
    $arguments = $link.Arguments
    if ([IO.Path]::GetFileName($program) -notin @('msedge_proxy.exe', 'chrome_proxy.exe') -or -not [IO.File]::Exists($program)) {
        throw '请选择从 Edge 或 Chrome 安装的 Muse 网页应用快捷方式。'
    }
    $url = [regex]::Match($arguments, '(?:^|\s)--app-url="?([^\s"]+)"?(?=\s|$)').Groups[1].Value
    $address = $null
    if (-not [Uri]::TryCreate($url, [UriKind]::Absolute, [ref]$address) -or $address.Scheme -ne 'https' -or
        $address.DnsSafeHost -ne 'muse.ai' -or $address.Port -ne 443 -or $address.UserInfo) {
        throw '快捷方式未指向 https://muse.ai/ 。'
    }
    $appId = [regex]::Match($arguments, '(?:^|\s)--app-id=([a-p]{32})(?=\s|$)').Groups[1].Value
    if (-not $appId) { throw 'Muse 快捷方式未提供有效的网页应用 ID。' }
    $options = '--app-id=' + $appId + ' --app-url=https://muse.ai/'
    $profile = [regex]::Match($arguments, '(?:^|\s)--profile-directory=(?:"([^"]+)"|([^\s"]+))(?=\s|$)')
    if ($profile.Success) {
        $name = $profile.Groups[1].Value + $profile.Groups[2].Value
        if ($name -notmatch '^[\p{L}\p{N} _()-]{1,80}$') { throw 'Muse 快捷方式的浏览器配置名称无效。' }
        $options += ' --profile-directory="' + $name + '"'
    }
    return @{ Program = $program; Options = $options }
}

function New-Label([string]$text) {
    $label = [Windows.Forms.Label]::new()
    $label.Text = $text
    $label.AutoSize = $true
    $label.Anchor = 'Left'
    $label.Margin = [Windows.Forms.Padding]::new(0, 5, 0, 4)
    return $label
}

function New-Editor([string]$name, [string]$label) {
    $editor = [Windows.Forms.TextBox]::new()
    $editor.Name = $name
    $editor.AccessibleName = $label
    $editor.Multiline = $true
    $editor.AcceptsReturn = $true
    $editor.MaxLength = 100000
    $editor.ScrollBars = 'Vertical'
    $editor.Dock = 'Fill'
    $editor.BackColor = [Drawing.Color]::White
    $editor.Margin = [Windows.Forms.Padding]::new(0, 1, 0, 6)
    return $editor
}

function New-Action([string]$text, [string]$name) {
    $button = [Windows.Forms.Button]::new()
    $button.Text = $text
    $button.Name = $name
    $button.AutoSize = $true
    $button.Padding = [Windows.Forms.Padding]::new(9, 2, 9, 2)
    $button.Margin = [Windows.Forms.Padding]::new(0, 2, 8, 2)
    return $button
}

function Show-Handoff($request, $launch) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = [Windows.Forms.Form]::new()
    $form.Name = 'AgentDeckMuseHandoff'
    $form.Text = [string]$request.role + ' · Muse 网页交接'
    $form.Font = [Drawing.Font]::new('Microsoft YaHei UI', 10)
    $form.AutoScaleMode = 'Dpi'
    $form.StartPosition = 'CenterScreen'
    $form.MinimumSize = [Drawing.Size]::new(510, 460)
    $form.Size = [Drawing.Size]::new(700, 650)
    $form.BackColor = [Drawing.Color]::FromArgb(249, 249, 247)
    $form.ShowIcon = $false

    $grid = [Windows.Forms.TableLayoutPanel]::new()
    $grid.Dock = 'Fill'
    $grid.ColumnCount = 1
    $grid.Padding = [Windows.Forms.Padding]::new(18, 12, 18, 12)
    $grid.RowCount = 8
    foreach ($row in 0..7) {
        $style = [Windows.Forms.RowStyle]::new([Windows.Forms.SizeType]::AutoSize)
        if ($row -eq 2 -or $row -eq 5) {
            $style.SizeType = 'Percent'
            $style.Height = 50
        }
        [void]$grid.RowStyles.Add($style)
    }
    $form.Controls.Add($grid)
    $guide = New-Label '在网页中发送任务。如需参考本机文件，可自行补充材料。'
    $guide.ForeColor = [Drawing.Color]::FromArgb(78, 80, 84)
    $grid.Controls.Add($guide, 0, 0)
    $grid.Controls.Add((New-Label '发给 Muse 的任务（可编辑）'), 0, 1)
    $task = New-Editor 'TaskDraft' '发给 Muse 的任务'
    $task.Text = ([string]$request.draft -replace '\r?\n', [Environment]::NewLine)
    $grid.Controls.Add($task, 0, 2)
    $open = New-Action '复制任务并打开 Muse' 'OpenMuse'
    $open.Anchor = 'Left'
    $grid.Controls.Add($open, 0, 3)
    $grid.Controls.Add((New-Label '粘贴 Muse 的原文回复'), 0, 4)
    $reply = New-Editor 'MuseReply' 'Muse 的原文回复'
    $grid.Controls.Add($reply, 0, 5)
    $status = New-Label ' '
    $status.ForeColor = [Drawing.Color]::FromArgb(60, 81, 100)
    $status.AccessibleName = '交接状态'
    $grid.Controls.Add($status, 0, 6)
    $actions = [Windows.Forms.FlowLayoutPanel]::new()
    $actions.AutoSize = $true
    $actions.Dock = 'Fill'
    $actions.FlowDirection = 'RightToLeft'
    $actions.WrapContents = $false
    $actions.Margin = [Windows.Forms.Padding]::new(0)
    $send = New-Action '交回工作台' 'SubmitReply'
    $send.Enabled = $false
    $cancel = New-Action '取消' 'CancelHandoff'
    $actions.Controls.Add($send)
    $actions.Controls.Add($cancel)
    $grid.Controls.Add($actions, 0, 7)

    $result = @{ status = 'cancelled' }
    $timer = [Windows.Forms.Timer]::new()
    $timer.Interval = 29 * 60000
    $timer.Add_Tick({ $result.status = 'timeout'; $form.Close() })
    $task.Add_TextChanged({ $open.Enabled = -not [string]::IsNullOrWhiteSpace($task.Text) })
    $reply.Add_TextChanged({ $send.Enabled = -not [string]::IsNullOrWhiteSpace($reply.Text) })
    $open.Add_Click({
        try {
            [Windows.Forms.Clipboard]::SetText($task.Text, [Windows.Forms.TextDataFormat]::UnicodeText)
        } catch {
            $status.Text = '剪贴板正在使用，请重试，或手动复制任务。'
            return
        }
        try {
            $launcher = New-Object -ComObject Shell.Application
            $launcher.ShellExecute($launch.Program, $launch.Options, '', 'open', 1)
            $status.Text = '任务已复制。请到 Muse 粘贴并发送，收到回复后粘贴到这里。'
        } catch {
            $status.Text = '任务已复制。请从桌面打开 Muse 后粘贴。'
        }
    })
    $send.Add_Click({
        if ([string]::IsNullOrWhiteSpace($reply.Text)) { return }
        $result.reply = $reply.Text
        $result.status = 'submitted'
        $form.Close()
    })
    $cancel.Add_Click({ $form.Close() })
    $form.CancelButton = $cancel
    $form.Add_Shown({ $timer.Start() })
    try {
        [void]$form.ShowDialog()
    } finally {
        $timer.Dispose()
        $form.Dispose()
    }
    return $result
}

try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $launch = Get-MuseLaunch ([string]$request.shortcut)
    if ($Mode -eq 'check') {
        $output = @{ status = 'ready' }
    } else {
        $output = Show-Handoff $request $launch
    }
    [Console]::Out.Write(($output | ConvertTo-Json -Depth 4 -Compress))
} catch {
    [Console]::Out.Write((@{ error = $_.Exception.Message } | ConvertTo-Json -Compress))
}

