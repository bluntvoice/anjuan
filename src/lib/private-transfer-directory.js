import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const powerShell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const script = `
$ErrorActionPreference = 'Stop'
$root = Get-Item -LiteralPath $env:ANJUAN_TRANSFER_DIRECTORY -Force
if (-not $root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint) -or [IO.Directory]::GetFileSystemEntries($root.FullName).Count -ne 0) { throw 'Invalid new directory' }
$current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$ids = @($current, 'S-1-5-18', 'S-1-5-32-544') | Select-Object -Unique
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
foreach ($sid in $ids) {
  $principal = New-Object Security.Principal.SecurityIdentifier($sid)
  $rule = New-Object Security.AccessControl.FileSystemAccessRule($principal,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
  $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root.FullName -AclObject $acl
$got = Get-Acl -LiteralPath $root.FullName
$seen = @()
if (-not $got.AreAccessRulesProtected -or $got.Access.Count -ne $ids.Count) { throw 'ACL readback mismatch' }
foreach ($rule in $got.Access) {
  $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
  if ($sid -notin $ids -or $sid -in $seen -or $rule.IsInherited -or $rule.AccessControlType -ne 'Allow' -or
      [int]$rule.FileSystemRights -ne 2032127 -or [int]$rule.InheritanceFlags -ne 3 -or [int]$rule.PropagationFlags -ne 0) {
    throw 'ACL readback mismatch'
  }
  $seen += $sid
}
`;

export async function makePrivateTransferDirectory(directory) {
  fs.mkdirSync(directory, { mode: 0o700 });
  if (process.platform !== 'win32') return;
  const before = fs.lstatSync(directory, { bigint: true });
  try {
    const env = { ...process.env, ANJUAN_TRANSFER_DIRECTORY: directory };
    for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath') delete env[name];
    env.PSModulePath = path.join(path.dirname(powerShell), 'Modules');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
    const options = { env, windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] };
    if (process.env.ANJIAN_PREVIEW_ROOT) execFileSync(powerShell, args, options);
    else await run(powerShell, args, options);
    const after = fs.lstatSync(directory, { bigint: true });
    if (!after.isDirectory() || after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino) throw new Error('changed directory');
  } catch {
    throw Object.assign(new Error('无法验证新目录的 Windows 权限'), { code: 'private_directory_failed' });
  }
}
