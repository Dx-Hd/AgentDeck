'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { abortError } = require('./rpc.cjs');
const { terminateProcessTree, awaitChildClose } = require('./process-tree.cjs');

const MAX_BYTES = 4 * 1024 * 1024;
const versionOf = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(':');
const idOf = stat => ({ dev: String(stat.dev), ino: String(stat.ino) });
const digest = bytes => createHash('sha256').update(bytes).digest('base64');
const conflict = conflictReason => Object.assign(
  new Error('文件内容或路径身份已变化，写入冲突。'),
  { code: 'ACP_WRITE_CONFLICT', ...(conflictReason ? { conflictReason } : {}) }
);

async function inspect(file, { requireFile = false } = {}) {
  const directories = [];
  const parent = path.dirname(file);
  const root = path.parse(parent).root;
  let current = root;
  for (const part of ['', ...path.relative(root, parent).split(path.sep).filter(Boolean)]) {
    current = path.join(current, part);
    const stat = await lstat(current);
    if (stat && (!stat.isDirectory() || !stat.ino)) throw conflict();
    await rejectAlias(current, stat);
    directories.push({ path: current, id: stat ? idOf(stat) : null });
  }
  const entry = await lstat(file);
  if (!entry && !requireFile) return { directories, file: null };
  if (!entry?.isFile() || !entry.ino || entry.size > MAX_BYTES || (!requireFile && entry.nlink !== 1n)) {
    throw Object.assign(new Error('仅支持项目内的常规文本文件。'), { code: 'EACCES' });
  }
  await rejectAlias(file, entry);
  const handle = await fs.open(file, 'r');
  try {
    const before = await handle.stat({ bigint: true });
    if (versionOf(before) !== versionOf(entry)) throw conflict();
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const named = await lstat(file);
    if (length !== Number(before.size) || !named?.isFile() ||
        versionOf(before) !== versionOf(after) || versionOf(after) !== versionOf(named)) throw conflict();
    for (const dir of directories) {
      const stat = await lstat(dir.path);
      if (!stat?.isDirectory() || String(stat.dev) !== dir.id?.dev || String(stat.ino) !== dir.id?.ino) throw conflict();
    }
    const bytes = buffer.subarray(0, length);
    return {
      directories, bytes,
      file: { version: versionOf(after), hash: digest(bytes) },
    };
  } finally { await handle.close(); }
}

function lstat(file) {
  return fs.lstat(file, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

async function rejectAlias(file, stat) {
  if (!stat) return;
  const real = await fs.realpath(file);
  if (process.platform === 'win32' ? real.toLowerCase() !== file.toLowerCase() : real !== file) throw conflict();
}

function sameDirectories(a, b) {
  return Array.isArray(a?.directories) && Array.isArray(b?.directories) &&
    a.directories.length === b.directories.length &&
    a.directories.every(({ id }, i) => id?.dev === b.directories[i].id?.dev && id?.ino === b.directories[i].id?.ino);
}

function sameVersion(a, b) {
  return a.file?.version === b.file?.version && a.file?.hash === b.file?.hash && sameDirectories(a, b);
}

function versionDifference(a, b) {
  if (!a || !b || !Array.isArray(a.directories) || !Array.isArray(b.directories)) return '';
  const completeFile = file => typeof file?.hash === 'string' && typeof file?.version === 'string';
  if ((a.file !== null && !completeFile(a.file)) || (b.file !== null && !completeFile(b.file))) return '';
  if (a.file === null && b.file) return 'appeared';
  if (a.file && b.file === null) return 'disappeared';
  if (!sameDirectories(a, b)) return 'parent-changed';
  if (a.file && b.file) {
    if (a.file.hash !== b.file.hash) return 'content-changed';
    if (a.file.version !== b.file.version) return 'version-changed';
  }
  return '';
}

// The directory chain excludes delete sharing. The source handle excludes write
// and delete sharing, validates the live version, and moves that very handle.
// Neither the draft install nor the possible restoration can replace a name.
const windowsCommit = String.raw`
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class AgentDeckFileCommit {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint Attributes;
    public longParts Creation, Access, Write;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    [StructLayout(LayoutKind.Sequential)]
    public struct longParts { public uint Low, High; }
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BasicInfo {
    public long Creation, Access, Write, Change;
    public uint Attributes;
  }

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info result);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int type, out BasicInfo result, uint size);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle file, int type, IntPtr data, uint size);
  [StructLayout(LayoutKind.Sequential)]
  struct IoStatus { public IntPtr Status, Information; }
  [StructLayout(LayoutKind.Sequential)]
  struct UnicodeName { public ushort Length, MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)]
  struct ObjectAttributes {
    public int Length;
    public IntPtr Root, Name;
    public uint Flags;
    public IntPtr Security, QualityOfService;
  }
  [DllImport("ntdll.dll")]
  static extern int NtSetInformationFile(SafeFileHandle file, out IoStatus result, IntPtr data, uint size, int type);
  [DllImport("ntdll.dll")]
  static extern int NtCreateFile(out SafeFileHandle file, uint access, ref ObjectAttributes attributes,
    out IoStatus result, IntPtr allocation, uint fileAttributes, uint share, uint disposition,
    uint options, IntPtr extended, uint extendedLength);
  [DllImport("ntdll.dll")]
  static extern int RtlNtStatusToDosError(int status);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
  static extern uint GetDriveTypeW(string root);

  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static void Require(bool ok) { if (!ok) throw new Win32Exception(6800); }
  static void CheckStatus(int status) { if (status < 0) throw new Win32Exception(RtlNtStatusToDosError(status)); }

  static SafeFileHandle OpenRoot(string name) {
    // BACKUP_SEMANTICS and OPEN_REPARSE_POINT.
    var handle = CreateFileW(name, 0xa1, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle.IsInvalid) {
      int error = Marshal.GetLastWin32Error();
      handle.Dispose();
      throw new Win32Exception(error);
    }
    return handle;
  }

  static SafeFileHandle OpenChild(SafeFileHandle parent, string name, uint access, uint share,
      bool directory, bool create = false) {
    var nameBuffer = Marshal.StringToHGlobalUni(name);
    var nameStruct = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeName)));
    try {
      ushort length = checked((ushort)(name.Length * 2));
      Marshal.StructureToPtr(new UnicodeName { Length = length, MaximumLength = length, Buffer = nameBuffer }, nameStruct, false);
      var attributes = new ObjectAttributes {
        Length = Marshal.SizeOf(typeof(ObjectAttributes)),
        Root = parent.DangerousGetHandle(), Name = nameStruct, Flags = 0x40 // OBJ_CASE_INSENSITIVE
      };
      // OPEN_REPARSE_POINT, SYNCHRONOUS_IO_NONALERT, and the expected entry type.
      uint options = 0x00200020u | (directory ? 1u : 0x40u);
      SafeFileHandle handle;
      IoStatus result;
      CheckStatus(NtCreateFile(out handle, access | 0x100000, ref attributes, out result,
        IntPtr.Zero, directory ? 0u : 0x80u, share, create ? 2u : 1u, options, IntPtr.Zero, 0));
      return handle;
    } finally {
      Marshal.FreeHGlobal(nameStruct);
      Marshal.FreeHGlobal(nameBuffer);
    }
  }

  static Info Identify(SafeFileHandle handle, string dev, string ino, bool directory) {
    Info info;
    Check(GetFileInformationByHandle(handle, out info));
    Require((info.Attributes & 0x400) == 0 && ((info.Attributes & 0x10) != 0) == directory);
    if (ino.Length != 0)
      Require(info.Volume.ToString() == dev && (((ulong)info.IndexHigh << 32) | info.IndexLow).ToString() == ino);
    return info;
  }

  static void ValidateVersion(SafeFileHandle file, string[] expected) {
    var info = Identify(file, expected[0], expected[1], false);
    if ((info.Attributes & 1) != 0) throw new Win32Exception(5); // FILE_ATTRIBUTE_READONLY
    BasicInfo basic;
    Check(GetFileInformationByHandleEx(file, 0, out basic, (uint)Marshal.SizeOf(typeof(BasicInfo))));
    const long epoch = 116444736000000000L;
    Require(info.Links == 1 && info.SizeHigh == 0 && info.SizeLow.ToString() == expected[2] &&
      ((basic.Write - epoch) * 100).ToString() == expected[3] &&
      ((basic.Change - epoch) * 100).ToString() == expected[4]);
  }

  static void Rename(SafeFileHandle handle, SafeFileHandle directory, string destination) {
    // FILE_RENAME_INFORMATION with ReplaceIfExists=FALSE and a handle-relative name.
    byte[] name = Encoding.Unicode.GetBytes(destination);
    int lengthOffset = IntPtr.Size * 2;
    int nameOffset = lengthOffset + 4;
    int size = nameOffset + name.Length + 2;
    var data = Marshal.AllocHGlobal(size);
    try {
      Marshal.Copy(new byte[size], 0, data, size);
      Marshal.WriteIntPtr(data, IntPtr.Size, directory.DangerousGetHandle());
      Marshal.WriteInt32(data, lengthOffset, name.Length);
      Marshal.Copy(name, 0, IntPtr.Add(data, nameOffset), name.Length);
      IoStatus result;
      CheckStatus(NtSetInformationFile(handle, out result, data, (uint)size, 10));
    } finally { Marshal.FreeHGlobal(data); }
  }

  static void Report(string line) {
    Console.WriteLine(line);
    Console.Out.Flush();
  }

  static bool Remove(SafeFileHandle handle) {
    if (handle == null) return true;
    var data = Marshal.AllocHGlobal(1);
    try {
      Marshal.WriteByte(data, 1);
      return SetFileInformationByHandle(handle, 4, data, 1); // FileDispositionInfo
    } finally { Marshal.FreeHGlobal(data); }
  }

  public static void Run(string target, string stage, string[] dirs, string[] devs, string[] inos,
      string version, string hash, string content) {
    var locks = new List<SafeFileHandle>();
    SafeFileHandle original = null, candidate = null, journalHandle = null, stageHandle = null;
    FileStream originalStream = null, draftStream = null, journalStream = null;
    bool displaced = false, committed = false, confirmed = false, cancelled = false;
    int failure = 0;
    string targetName = Path.GetFileName(target);
    SafeFileHandle parent = null;
    try {
      Require(GetDriveTypeW(Path.GetPathRoot(target)) == 3); // Local fixed volume.
      Report("ready");
      if (Console.ReadLine() != "commit") { cancelled = true; return; }
      for (int i = 0; i < dirs.Length; i++) {
        var handle = i == 0 ? OpenRoot(dirs[i]) :
          OpenChild(parent, Path.GetFileName(dirs[i]), 0xa1, 3, true, inos[i].Length == 0);
        locks.Add(handle);
        Identify(handle, devs[i], inos[i], true);
        parent = handle;
      }
      stageHandle = OpenChild(parent, Path.GetFileName(stage), 0x100a1, 3, true, true);
      Identify(stageHandle, "", "", true);
      candidate = OpenChild(stageHandle, "draft", 0x40010080, 1, false, true); // Write, delete, read attributes.
      draftStream = new FileStream(candidate, FileAccess.Write);
      byte[] draftBytes = Convert.FromBase64String(content);
      draftStream.Write(draftBytes, 0, draftBytes.Length);
      draftStream.Flush(true);
      var draftInfo = Identify(candidate, "", "", false);
      journalHandle = OpenChild(stageHandle, "target", 0x40010000, 1, false, true);
      journalStream = new FileStream(journalHandle, FileAccess.Write);
      ulong draftId = ((ulong)draftInfo.IndexHigh << 32) | draftInfo.IndexLow;
      byte[] receipt = Encoding.UTF8.GetBytes(target + "\n" + draftInfo.Volume + ":" + draftId);
      journalStream.Write(receipt, 0, receipt.Length);
      journalStream.Flush(true);
      Report("prepared");
      if (Console.ReadLine() != "validate") { cancelled = true; return; }
      if (hash.Length != 0) {
        string[] expected = version.Split(':');
        // Require read, write-data and delete access, while only sharing reads.
        original = OpenChild(parent, targetName, 0x80010002, 1, false);
        ValidateVersion(original, expected);
        originalStream = new FileStream(original, FileAccess.Read);
        using (var sha = SHA256.Create())
          Require(Convert.ToBase64String(sha.ComputeHash(originalStream)) == hash);
        ValidateVersion(original, expected);
        Rename(original, stageHandle, "original");
        displaced = true;
      }
      Report(displaced ? "displaced" : "staged");
      if (Console.ReadLine() != "install") {
        cancelled = true;
        return;
      }
      Rename(candidate, parent, targetName);
      committed = true;
      Report("committed");
      confirmed = Console.ReadLine() == "ack";
    } catch (Win32Exception error) { failure = error.NativeErrorCode; }
      catch (Exception) { failure = 1; }
    finally {
      if (displaced && !committed) {
        try { Rename(original, parent, targetName); displaced = false; }
        catch (Win32Exception) { /* Keep the original and target journal for recovery. */ }
      }
      bool retain = committed ? !confirmed : displaced;
      if (!retain) {
        bool removed = committed ? !displaced || Remove(original) : Remove(candidate);
        retain = !removed || !Remove(journalHandle);
      }
      if (originalStream != null) originalStream.Dispose();
      if (draftStream != null) draftStream.Dispose();
      if (journalStream != null) journalStream.Dispose();
      if (original != null) original.Dispose();
      if (candidate != null) candidate.Dispose();
      if (journalHandle != null) journalHandle.Dispose();
      if (stageHandle != null) {
        if (!retain) retain = !Remove(stageHandle);
        stageHandle.Dispose();
      }
      for (int i = locks.Count - 1; i >= 0; i--) locks[i].Dispose();
      if (retain) Report("retained");
      if (!committed) Report(cancelled ? "cancelled" : "error " + failure);
    }
  }
}
`;

const command = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$request = ConvertFrom-Json -InputObject ([Console]::ReadLine())
Add-Type -TypeDefinition $request.source
[AgentDeckFileCommit]::Run($request.target, $request.stage, $request.paths, $request.devs,
  $request.inos, [string]$request.version, [string]$request.hash, $request.content)
`;

async function commit(file, expected, bytes, isCancelled, record, options = {}) {
  if (isCancelled()) throw abortError();
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(file)) {
    throw Object.assign(new Error('此安全写入仅支持 Windows 本地固定卷。'), { code: 'ENOTSUP' });
  }
  const current = await inspect(file).catch(error => {
    if (error.code === 'EACCES' || error.code === 'ENOTDIR') throw conflict();
    throw error;
  });
  if (!sameVersion(expected, current)) throw conflict(versionDifference(expected, current));
  if (isCancelled()) throw abortError();
  const stage = path.join(path.dirname(file), '.agentdeck-acp-' + randomUUID());
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const payload = JSON.stringify({
    source: windowsCommit, target: file, stage, content: bytes.toString('base64'),
    hash: expected.file?.hash, version: expected.file?.version,
    paths: expected.directories.map(dir => dir.path),
    devs: expected.directories.map(dir => dir.id?.dev || ''),
    inos: expected.directories.map(dir => dir.id?.ino || ''),
  });
  const child = childProcess.spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let started = false, prepared = false, committed = false, acknowledged = false;
  let retained = false, cancelled = false, persistenceFailed = false, timedOut = false, failure;
  let exitTimer;
  const timeoutMs = options?.timeoutMs ?? 45000;
  const exitGraceMs = options?.exitGraceMs ?? 8000;
  const scheduleExitGuard = () => {
    if (exitTimer) return;
    exitTimer = setTimeout(() => {
      timedOut = true;
      void terminateProcessTree(child);
    }, exitGraceMs);
    exitTimer.unref?.();
  };
  const commitTimer = setTimeout(() => {
    timedOut = true;
    void terminateProcessTree(child);
  }, timeoutMs);
  commitTimer.unref?.();
  let diagnostic = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1500); });
  child.stdin.on('error', () => {}); // The worker's close status determines the outcome.
  const closed = new Promise((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    if (line === 'ready') {
      started = !isCancelled();
      if (started) child.stdin.write('commit\n');
      else { child.stdin.end('cancel\n'); scheduleExitGuard(); }
    } else if (line === 'prepared') {
      prepared = true;
      // Persist the location while the original is still at the target name.
      persistenceFailed = record({ status: 'unknown', recoveryPath: stage }) === false;
      if (persistenceFailed || isCancelled()) { child.stdin.end('cancel\n'); scheduleExitGuard(); }
      else child.stdin.write('validate\n');
    } else if (line === 'displaced' || line === 'staged') {
      if (isCancelled()) { child.stdin.end('cancel\n'); scheduleExitGuard(); }
      else child.stdin.write('install\n');
    } else if (line === 'committed') {
      committed = true;
      acknowledged = record({ committed: true, recoveryPath: stage, recoveryPending: true }) === true;
      // EOF without an ACK leaves both the journal and any displaced original.
      child.stdin.end(acknowledged ? 'ack\n' : undefined);
      scheduleExitGuard();
    } else if (line === 'retained') retained = true;
    else if (line === 'cancelled') cancelled = true;
    else if (/^error \d+$/.test(line)) failure = Number(line.slice(6));
  });
  child.stdin.write(payload + '\n', 'utf8');
  let exit;
  try {
    const closeResult = await awaitChildClose(child, closed, timeoutMs + exitGraceMs + 2000, 3000);
    if (closeResult.timedOut) {
      timedOut = true;
      exit = child.exitCode ?? child.signalCode ?? null;
    } else {
      exit = await closed;
    }
  } finally {
    clearTimeout(commitTimer);
    clearTimeout(exitTimer);
    lines.close();
  }
  const unknown = started && !committed && !cancelled && failure === undefined;
  const versionConflict = [2, 3, 80, 183, 267, 6800].includes(failure);
  if (committed || retained || unknown) {
    record({ ...(committed ? { committed: true } : { status: unknown ? 'unknown' : cancelled ? 'cancelled' : 'conflict' }),
      ...(versionConflict && !committed && !unknown && !cancelled && !persistenceFailed ? { conflictStage: 'commit-write' } : {}),
      ...(retained || unknown || (committed && (!acknowledged || exit !== 0)) ? { recoveryPath: stage } : {}) });
  } else if (prepared) record(null);
  if (committed) return;
  const suffix = retained || unknown ? ` 恢复目录：${stage}` : '';
  if (persistenceFailed) throw Object.assign(new Error(`无法保存恢复回执，写入已停止。${suffix}`), { code: 'ACP_WRITE_RECEIPT_FAILED' });
  if (cancelled) {
    const error = abortError();
    error.message += suffix;
    throw error;
  }
  if (!started && timedOut && failure === undefined) {
    throw Object.assign(new Error('安全写入超时。'), { code: 'ETIMEDOUT' });
  }
  if (unknown) throw Object.assign(new Error(`安全写入结果未知。${suffix}`), { code: 'ACP_WRITE_UNKNOWN' });
  if (versionConflict) {
    const error = conflict();
    error.message += suffix;
    throw error;
  }
  const code = [32, 33].includes(failure) ? 'EBUSY' : failure === 5 ? 'EACCES' : 'ACP_WRITE_FAILED';
  throw Object.assign(new Error(`安全写入失败（${failure ?? exit}）。${suffix || diagnostic.trim()}`), { code });
}

module.exports = { inspect, sameVersion, versionDifference, commit, conflict };
