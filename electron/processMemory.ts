/**
 * Read-only process memory. Opens the process with query rights only, reads the
 * working set and private bytes, and closes the handle. It never reads or writes
 * the process address space and never injects anything.
 */
import koffi from 'koffi';

export interface ProcessMemory {
  pid: number;
  name: string;
  workingSet: number;
  privateBytes: number;
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TH32CS_SNAPPROCESS = 0x00000002;

interface Api {
  CreateToolhelp32Snapshot: (flags: number, pid: number) => unknown;
  Process32FirstW: (snap: unknown, entry: Buffer) => boolean;
  Process32NextW: (snap: unknown, entry: Buffer) => boolean;
  OpenProcess: (access: number, inherit: boolean, pid: number) => unknown;
  CloseHandle: (handle: unknown) => boolean;
  GetProcessMemoryInfo: (handle: unknown, counters: Buffer, size: number) => boolean;
}

let api: Api | null = null;

function load(): Api | null {
  if (process.platform !== 'win32') return null;
  if (api) return api;
  try {
    const kernel = koffi.load('kernel32.dll');
    const psapi = koffi.load('psapi.dll');
    api = {
      CreateToolhelp32Snapshot: kernel.func('__stdcall', 'CreateToolhelp32Snapshot', 'void *', ['uint32', 'uint32']),
      Process32FirstW: kernel.func('__stdcall', 'Process32FirstW', 'bool', ['void *', 'void *']),
      Process32NextW: kernel.func('__stdcall', 'Process32NextW', 'bool', ['void *', 'void *']),
      OpenProcess: kernel.func('__stdcall', 'OpenProcess', 'void *', ['uint32', 'bool', 'uint32']),
      CloseHandle: kernel.func('__stdcall', 'CloseHandle', 'bool', ['void *']),
      GetProcessMemoryInfo: psapi.func('__stdcall', 'GetProcessMemoryInfo', 'bool', ['void *', 'void *', 'uint32']),
    };
    return api;
  } catch {
    return null;
  }
}

/** PROCESSENTRY32W is 568 bytes on 64-bit Windows. szExeFile starts at offset 44. */
function exeName(entry: Buffer): string {
  return entry.toString('utf16le', 44, 44 + 260 * 2).replace(/\0.*$/, '');
}

function readOne(native: Api, pid: number, name: string): ProcessMemory | null {
  const handle = native.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!handle) return null;
  try {
    const counters = Buffer.alloc(80);
    counters.writeUInt32LE(80, 0);
    if (!native.GetProcessMemoryInfo(handle, counters, 80)) return null;
    return {
      pid,
      name,
      workingSet: Number(counters.readBigUInt64LE(16)),
      privateBytes: Number(counters.readBigUInt64LE(72)),
    };
  } catch {
    return null;
  } finally {
    try {
      native.CloseHandle(handle);
    } catch {
      /* the handle is gone */
    }
  }
}

/** First process whose exe name matches, case-insensitive. Null when none is running or this is not Windows. */
export function memoryOfProcess(names: string[]): ProcessMemory | null {
  const native = load();
  if (!native) return null;
  const want = new Set(names.map((name) => name.toLowerCase()));
  const snap = native.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (!snap) return null;
  try {
    const entry = Buffer.alloc(568);
    entry.writeUInt32LE(568, 0);
    let ok = native.Process32FirstW(snap, entry);
    while (ok) {
      const name = exeName(entry);
      if (want.has(name.toLowerCase())) {
        const pid = entry.readUInt32LE(8);
        const row = readOne(native, pid, name);
        if (row) return row;
      }
      entry.writeUInt32LE(568, 0);
      ok = native.Process32NextW(snap, entry);
    }
    return null;
  } catch {
    return null;
  } finally {
    try {
      native.CloseHandle(snap);
    } catch {
      /* snapshot already closed */
    }
  }
}

export function memoryOfPid(pid: number, name: string): ProcessMemory | null {
  const native = load();
  if (!native) return null;
  return readOne(native, pid, name);
}

/** This process and its children. Private bytes come from the OS query, not from the game's address space. */
export function memoryOfTree(rootPid: number, name: string): ProcessMemory {
  const native = load();
  const self = memoryOfPid(rootPid, name);
  if (!native) {
    const usage = process.memoryUsage();
    return { pid: rootPid, name, workingSet: usage.rss, privateBytes: usage.rss };
  }
  let workingSet = self?.workingSet ?? 0;
  let privateBytes = self?.privateBytes ?? 0;
  const snap = native.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (!snap) return { pid: rootPid, name, workingSet, privateBytes };
  try {
    const entry = Buffer.alloc(568);
    const parents = new Set<number>([rootPid]);
    const rows: { pid: number; parent: number; name: string }[] = [];
    entry.writeUInt32LE(568, 0);
    let ok = native.Process32FirstW(snap, entry);
    while (ok) {
      rows.push({ pid: entry.readUInt32LE(8), parent: entry.readUInt32LE(32), name: exeName(entry) });
      entry.writeUInt32LE(568, 0);
      ok = native.Process32NextW(snap, entry);
    }
    let grew = true;
    while (grew) {
      grew = false;
      for (const row of rows) {
        if (parents.has(row.pid) || !parents.has(row.parent)) continue;
        parents.add(row.pid);
        grew = true;
        const mem = readOne(native, row.pid, row.name);
        if (!mem) continue;
        workingSet += mem.workingSet;
        privateBytes += mem.privateBytes;
      }
    }
  } catch {
    /* keep what was read */
  } finally {
    try {
      native.CloseHandle(snap);
    } catch {
      /* already closed */
    }
  }
  return { pid: rootPid, name, workingSet, privateBytes };
}
