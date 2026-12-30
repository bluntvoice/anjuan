param(
  [Parameter(Mandatory)][string]$Guard,
  [Parameter(Mandatory)][string]$Fixture
)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($Fixture)
$exe = [IO.Path]::GetFullPath($Guard)
if (![IO.File]::Exists($exe)) { throw 'The compiled guard is required.' }
if ([IO.Directory]::Exists($root) -or [IO.File]::Exists($root)) { throw 'Use a new isolated fixture path.' }
[IO.Directory]::CreateDirectory($root) > $null
$target = Join-Path $root '中文 安装#&'
[IO.Directory]::CreateDirectory($target) > $null
$keys = 'Software\AnjuanGuardFixture-' + [Guid]::NewGuid().ToString('N')
$rows = [Collections.Generic.List[object]]::new()
$registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser','Registry64')
$identity = 'local.anjuan.installguard.fixture'
$app = 'synthetic.exe'
$uninstaller = 'Uninstall synthetic.exe'
$old = '2.12.6'
$new = '2.12.7'

function Check-Guard([string]$label, [string]$step, [string]$version, [string]$directory, [int]$expected) {
  & $exe $step $directory $identity $version $app $uninstaller "$keys\Install" "$keys\Uninstall" 40
  $rc = $LASTEXITCODE
  $rows.Add([ordered]@{test=$label;exitCode=$rc;expected=$expected})
  if ($rc -ne $expected) { throw "$label returned $rc; expected $expected." }
}

try {
  Check-Guard 'Fresh empty Chinese install target' install $old $target 0
  [IO.File]::WriteAllText((Join-Path $target $app),'fixture application')
  [IO.File]::WriteAllText((Join-Path $target $uninstaller),'fixture uninstaller')
  $appHash = (Get-FileHash -LiteralPath (Join-Path $target $app)).Hash.ToLowerInvariant()
  $inventory = "$identity" + [char]9 + $old + [char]9 + $app + [char]10 + $appHash + [char]9 + $app + [char]10
  [IO.File]::WriteAllText((Join-Path $target '.anjuan-install-manifest'),$inventory,[Text.UTF8Encoding]::new($false))
  Check-Guard 'Fresh refuses non-empty target' install $old $target 42
  $installKey = $registry.CreateSubKey("$keys\Install")
  try { $installKey.SetValue('InstallLocation',$target) } finally { $installKey.Dispose() }
  $uninstallKey = $registry.CreateSubKey("$keys\Uninstall")
  try {
    $uninstallKey.SetValue('DisplayVersion',$old)
    $uninstallKey.SetValue('UninstallString',('"{0}" /currentuser' -f (Join-Path $target $uninstaller)))
  } finally { $uninstallKey.Dispose() }
  Check-Guard 'Record signed-off inventory after setup' record $old $target 0
  Check-Guard 'Same version' install $old $target 0
  Check-Guard 'Upgrade preflight' install $new $target 0
  Check-Guard 'Upgrade to prerelease of next version' install '2.12.7-alpha.1' $target 0
  Check-Guard 'Downgrade to prerelease of same version refused' install '2.12.6-rc.1' $target 42
  Check-Guard 'Invalid prerelease suffix refused' install '2.12.7-dev.1' $target 42
  Check-Guard 'Leading-zero version refused' install '2.12.07' $target 42
  Check-Guard 'Downgrade refused' install 2.12.5 $target 42
  $handle = [IO.File]::Open((Join-Path $target $app),'Open','Read','None')
  try { Check-Guard 'Exclusive lock refused' install $new $target 42 } finally { $handle.Dispose() }
  $keep = Join-Path $target 'keep.txt'
  [IO.File]::WriteAllText($keep,'unrelated data')
  Check-Guard 'Uninstall preserves unowned payload' remove $old $target 42
  if ([IO.File]::ReadAllText($keep) -ne 'unrelated data') { throw 'Unrelated fixture data changed.' }
  [IO.File]::Delete($keep)
  $link = New-Item -ItemType HardLink -Path (Join-Path $root 'other-name.exe') -Target (Join-Path $target $app)
  Check-Guard 'Hardlink refused' remove $old $target 42
  [IO.File]::Delete($link.FullName)
  [IO.File]::Move((Join-Path $target $app),(Join-Path $root 'interrupted.exe'))
  Check-Guard 'Incomplete prior application refused' install $new $target 42
  [IO.File]::Move((Join-Path $root 'interrupted.exe'),(Join-Path $target $app))
  Check-Guard 'Restored exact application can retry' install $new $target 0
  $retained = Join-Path $root 'outside-data.txt'
  [IO.File]::WriteAllText($retained,'unrelated synthetic data outside install root')
  Check-Guard 'Uninstall bounded to approved payload' remove $old $target 0
  if ([IO.File]::Exists((Join-Path $target $app)) -or ![IO.File]::Exists($retained) -or
      ![IO.File]::Exists((Join-Path $target $uninstaller))) {
    throw 'Guard removal scope failed.'
  }

  # Verify prerelease version record, upgrade, numeric pre-number ordering, downgrade refusal, and removal.
  $preTarget = Join-Path $root 'prerelease-target'
  [IO.Directory]::CreateDirectory($preTarget) > $null
  $preVer = '2.12.7-beta.2'
  $registry.DeleteSubKey("$keys\Uninstall",$false)
  $registry.DeleteSubKey("$keys\Install",$false)
  Check-Guard 'Fresh prerelease install target' install $preVer $preTarget 0
  [IO.File]::WriteAllText((Join-Path $preTarget $app),'fixture prerelease application')
  [IO.File]::WriteAllText((Join-Path $preTarget $uninstaller),'fixture prerelease uninstaller')
  $preHash = (Get-FileHash -LiteralPath (Join-Path $preTarget $app)).Hash.ToLowerInvariant()
  $preInventory = "$identity" + [char]9 + $preVer + [char]9 + $app + [char]10 + $preHash + [char]9 + $app + [char]10
  [IO.File]::WriteAllText((Join-Path $preTarget '.anjuan-install-manifest'),$preInventory,[Text.UTF8Encoding]::new($false))
  $preInstallKey = $registry.CreateSubKey("$keys\Install")
  try { $preInstallKey.SetValue('InstallLocation',$preTarget) } finally { $preInstallKey.Dispose() }
  $preUninstallKey = $registry.CreateSubKey("$keys\Uninstall")
  try {
    $preUninstallKey.SetValue('DisplayVersion',$preVer)
    $preUninstallKey.SetValue('UninstallString',('"{0}" /currentuser' -f (Join-Path $preTarget $uninstaller)))
  } finally { $preUninstallKey.Dispose() }
  Check-Guard 'Record prerelease inventory' record $preVer $preTarget 0
  Check-Guard 'Same prerelease version allowed' install $preVer $preTarget 0
  Check-Guard 'Numeric prerelease upgrade (beta.10 > beta.2)' install '2.12.7-beta.10' $preTarget 0
  Check-Guard 'Stage prerelease upgrade (rc.1 > beta.2)' install '2.12.7-rc.1' $preTarget 0
  Check-Guard 'Upgrade prerelease to stable allowed' install '2.12.7' $preTarget 0
  Check-Guard 'Downgrade prerelease stage refused (alpha.9 < beta.2)' install '2.12.7-alpha.9' $preTarget 42
  Check-Guard 'Downgrade prerelease number refused (beta.1 < beta.2)' install '2.12.7-beta.1' $preTarget 42
  Check-Guard 'Downgrade prerelease to older stable refused' install '2.12.6' $preTarget 42
  Check-Guard 'Prerelease bounded uninstall' remove $preVer $preTarget 0
  if ([IO.File]::Exists((Join-Path $preTarget $app))) { throw 'Prerelease guard removal failed.' }

  $rows | ConvertTo-Json
} finally {
  try {
    $registry.DeleteSubKey("$keys\Uninstall",$false)
    $registry.DeleteSubKey("$keys\Install",$false)
    $registry.DeleteSubKey($keys,$false)
  } finally {
    $registry.Dispose()
  }
}
