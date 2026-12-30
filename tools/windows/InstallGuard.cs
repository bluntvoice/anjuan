using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

internal static class InstallGuard
{
    private const string Manifest = ".anjuan-install-manifest";
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private static readonly Regex SemVerPattern = new Regex(
        @"^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$",
        RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private struct SemVer : IComparable<SemVer>
    {
        public ulong Major, Minor, Patch, PreNumber;
        public int StageRank;

        public int CompareTo(SemVer other)
        {
            int c = Major.CompareTo(other.Major);
            if (c != 0) return c;
            c = Minor.CompareTo(other.Minor);
            if (c != 0) return c;
            c = Patch.CompareTo(other.Patch);
            if (c != 0) return c;
            c = StageRank.CompareTo(other.StageRank);
            if (c != 0) return c;
            return PreNumber.CompareTo(other.PreNumber);
        }
    }

    private static ulong ParseSemVerNumber(string segment)
    {
        Require(!string.IsNullOrEmpty(segment) && !(segment.Length > 1 && segment[0] == '0'),
            "Invalid semantic version.");
        ulong value;
        Require(ulong.TryParse(segment, out value), "Invalid semantic version.");
        return value;
    }

    private static SemVer ParseSemVer(string raw)
    {
        Require(!string.IsNullOrEmpty(raw), "Invalid semantic version.");
        var match = SemVerPattern.Match(raw);
        Require(match.Success, "Invalid semantic version.");
        string stage = match.Groups[4].Value;
        int rank = stage == "alpha" ? 0 : stage == "beta" ? 1 : stage == "rc" ? 2 : 3;
        ulong preNumber = match.Groups[5].Success ? ParseSemVerNumber(match.Groups[5].Value) : 0UL;
        return new SemVer
        {
            Major = ParseSemVerNumber(match.Groups[1].Value),
            Minor = ParseSemVerNumber(match.Groups[2].Value),
            Patch = ParseSemVerNumber(match.Groups[3].Value),
            StageRank = rank,
            PreNumber = preNumber
        };
    }

    private static int CompareVersions(string left, string right)
    {
        return ParseSemVer(left).CompareTo(ParseSemVer(right));
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint capacity, uint flags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
        public uint VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    private static void Require(bool accepted, string message)
    {
        if (!accepted) throw new InvalidOperationException(message);
    }

    private static string Hash(string path, bool exclusive)
    {
        using (var input = File.Open(path, FileMode.Open, FileAccess.Read, exclusive ? FileShare.None : FileShare.Read))
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
    }

    private static FileAttributes? Attributes(string path)
    {
        try { return File.GetAttributes(path); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    private static void CheckEntity(string path, bool directory)
    {
        var attributes = Attributes(path);
        Require(attributes.HasValue && (attributes.Value & FileAttributes.ReparsePoint) == 0
            && ((attributes.Value & FileAttributes.Directory) != 0) == directory, "Unexpected path entity.");
        using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero))
        {
            if (handle.IsInvalid) throw new Win32Exception();
            var final = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandle(handle, final, (uint)final.Capacity, 0);
            Require(length > 0 && length < final.Capacity && Names.Equals(final.ToString(), @"\\?\" + path),
                "Path does not resolve to the selected entity.");
            FileInformation information;
            if (!GetFileInformationByHandle(handle, out information)) throw new Win32Exception();
            Require((information.Attributes & 0x400) == 0 && (directory || information.Links == 1),
                "Reparse points or hard links are not permitted.");
        }
    }

    private static bool Contains(string parent, string child)
    {
        return Names.Equals(parent, child) || child.StartsWith(parent.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
    }

    private static string Target(string raw, int payloadPathLength)
    {
        Require(raw.Length >= 4 && raw[1] == ':' && raw[2] == '\\'
            && (('A' <= raw[0] && raw[0] <= 'Z') || ('a' <= raw[0] && raw[0] <= 'z'))
            && raw.IndexOfAny(new[] { '/', '*', '?', '"', '<', '>', '|', '\t', '\r', '\n' }) < 0,
            "Use an absolute local drive path.");
        string full = Path.GetFullPath(raw);
        Require(Names.Equals(full, raw) && !full.EndsWith("\\") && full.Length + payloadPathLength + 1 <= 247,
            "Choose a shorter, canonical install path.");
        Require(raw.Substring(3).Split('\\').All(segment => segment.Length > 0 && !segment.EndsWith(".")
            && !segment.EndsWith(" ") && segment.IndexOf(':') < 0), "Unsupported install path component.");
        foreach (var system in new[] { Environment.SpecialFolder.Windows, Environment.SpecialFolder.ProgramFiles,
            Environment.SpecialFolder.ProgramFilesX86 })
        {
            string reserved = Environment.GetFolderPath(system);
            Require(reserved.Length != 0 && !Contains(full, reserved) && !Contains(reserved, full),
                "System folders are outside the install scope.");
        }
        foreach (var reserved in new[] { Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) })
            Require(reserved.Length != 0 && !Contains(full, reserved), "Choose a dedicated application directory.");
        string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string documents = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        foreach (var data in new[] { Path.Combine(roaming, "anjian"), Path.Combine(roaming, "\u6848\u5377"),
            Path.Combine(documents, "\u6848\u5377\u6570\u636e") })
            Require(!Contains(full, data) && !Contains(data, full), "Install and user data must be separate.");
        for (string current = full; current != null; current = Path.GetDirectoryName(current))
            if (Attributes(current).HasValue) CheckEntity(current, true);
        return full;
    }

    private static void CheckProcesses(string target, string executable)
    {
        foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(executable)))
        using (process)
        {
            try
            {
                Require(!Names.Equals(process.MainModule.FileName, Path.Combine(target, executable)),
                    "Close all windows and wait for the installed application to exit.");
            }
            catch (InvalidOperationException)
            {
                if (!process.HasExited) throw;
            }
        }
    }

    private static void VerifyTree(string target, string identity, string version, string executable,
        string uninstaller, bool exclusive, bool remove)
    {
        string manifestPath = Path.Combine(target, Manifest);
        CheckEntity(manifestPath, false);
        var rows = File.ReadAllLines(manifestPath, Encoding.UTF8);
        Require(rows.Length > 1 && rows[0] == identity + "\t" + version + "\t" + executable, "Install inventory identity mismatch.");
        var files = new Dictionary<string, string>(Names);
        var directories = new HashSet<string>(Names);
        foreach (var row in rows.Skip(1))
        {
            var fields = row.Split('\t');
            Require(fields.Length == 2 && fields[0].Length == 64, "Invalid install inventory.");
            string path = Path.GetFullPath(Path.Combine(target, fields[1]));
            Require(Contains(target, path) && fields[1] == path.Substring(target.Length + 1)
                && !fields[1].Contains(":"), "Install inventory path escapes its directory.");
            files.Add(path, fields[0]);
            for (string folder = Path.GetDirectoryName(path); !Names.Equals(folder, target); folder = Path.GetDirectoryName(folder))
                directories.Add(folder);
        }
        string uninstallerPath = Path.Combine(target, uninstaller);
        Require(files.ContainsKey(Path.Combine(target, executable)) && !files.ContainsKey(uninstallerPath),
            "Missing the installed application inventory.");
        var remaining = new HashSet<string>(files.Keys, Names);
        remaining.Add(manifestPath);
        remaining.Add(uninstallerPath);
        var folders = new Stack<string>();
        folders.Push(target);
        while (folders.Count > 0)
        {
            string folder = folders.Pop();
            CheckEntity(folder, true);
            foreach (string item in Directory.EnumerateFileSystemEntries(folder))
            {
                if (directories.Contains(item)) { CheckEntity(item, true); folders.Push(item); }
                else
                {
                    Require(remaining.Remove(item), "Unrecognized content in the install directory. Preserve it and choose a clean directory.");
                    CheckEntity(item, false);
                    if (files.ContainsKey(item))
                        Require(Hash(item, exclusive) == files[item], "Application files are changed, missing, or in use.");
                }
            }
        }
        Require(remaining.Count == 0, "The prior installation is incomplete. Preserve this directory before recovery.");
        if (!remove) return;

        // Only listed files are removed. Unknown files cannot be deleted by recursive cleanup.
        foreach (var file in files.Keys)
        {
            CheckEntity(Path.GetDirectoryName(file), true);
            CheckEntity(file, false);
            File.Delete(file);
        }
        foreach (string folder in directories.OrderByDescending(value => value.Length))
            if (Directory.Exists(folder)) Directory.Delete(folder, false);
        CheckEntity(manifestPath, false);
        File.Delete(manifestPath);
    }

    public static int Main(string[] args)
    {
        try
        {
            Require(args.Length == 9, "Invalid installer guard arguments.");
            string operation = args[0], identity = args[2], version = args[3], executable = args[4], uninstaller = args[5];
            string target = Target(args[1], Int32.Parse(args[8]));
            CheckProcesses(target, executable);
            using (var user = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64))
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var registered = user.OpenSubKey(args[6], operation == "record"))
            using (var installed = user.OpenSubKey(args[7]))
            using (var system = machine.OpenSubKey(args[6]))
            {
                Require(system == null, "The installer supports current-user installations only.");
                if (operation == "install" && registered == null && installed == null)
                {
                    Require(!Directory.Exists(target) || !Directory.EnumerateFileSystemEntries(target).Any(),
                        "New installation requires an empty directory. Preserve any existing content.");
                    return 0;
                }
                Require(registered != null && installed != null && Names.Equals((string)registered.GetValue("InstallLocation"), target),
                    "The existing installation location cannot be changed or verified.");
                var installedVersion = (string)installed.GetValue("DisplayVersion");
                var uninstallPath = Path.Combine(target, uninstaller);
                Require(Names.Equals((string)installed.GetValue("UninstallString"), "\"" + uninstallPath + "\" /currentuser"),
                    "The existing uninstaller does not match the registered installation.");
                Require(CompareVersions(version, installedVersion) >= 0, "Downgrade is not supported. Use the installed version or a later version.");
                CheckEntity(uninstallPath, false);
                string manifestPath = Path.Combine(target, Manifest);
                CheckEntity(manifestPath, false);
                string manifestHash = Hash(manifestPath, true);
                string uninstallHash = Hash(uninstallPath, false);
                if (operation == "record")
                {
                    VerifyTree(target, identity, version, executable, uninstaller, true, false);
                    registered.SetValue("AnjuanInventorySha256", manifestHash);
                    registered.SetValue("AnjuanUninstallerSha256", uninstallHash);
                }
                else
                {
                    Require(manifestHash == (string)registered.GetValue("AnjuanInventorySha256")
                        && uninstallHash == (string)registered.GetValue("AnjuanUninstallerSha256"),
                        "The registered install inventory or uninstaller has changed. Preserve it for recovery.");
                    VerifyTree(target, identity, installedVersion, executable, uninstaller, true, operation == "remove");
                }
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 42;
        }
    }
}
