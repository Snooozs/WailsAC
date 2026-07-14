import os from "node:os";
import { readFile } from "node:fs/promises";
import { statfs } from "node:fs/promises";

type CpuSnapshot = { idle: number; total: number };
type NetSnapshot = { bytesIn: number; bytesOut: number; ts: number };

let lastCpu: CpuSnapshot | null = null;
let lastNet: NetSnapshot | null = null;

function takeCpuSnapshot(): CpuSnapshot {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const [type, time] of Object.entries(cpu.times)) {
      total += time;
      if (type === "idle") idle += time;
    }
  }
  return { idle, total };
}

function getCpuPercent(): number {
  const current = takeCpuSnapshot();
  if (!lastCpu) {
    lastCpu = current;
    return 0;
  }
  const deltaIdle = current.idle - lastCpu.idle;
  const deltaTotal = current.total - lastCpu.total;
  lastCpu = current;
  if (deltaTotal === 0) return 0;
  return Math.round((1 - deltaIdle / deltaTotal) * 100);
}

// Linux-only (/proc/net/dev) — os.networkInterfaces() has no traffic counters on any platform.
async function readProcNetDev(): Promise<{ bytesIn: number; bytesOut: number } | null> {
  try {
    const raw = await readFile("/proc/net/dev", "utf8");
    let bytesIn = 0;
    let bytesOut = 0;
    for (const line of raw.split("\n").slice(2)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10 || parts[0] === "lo:") continue;
      bytesIn += parseInt(parts[1] ?? "0") || 0;
      bytesOut += parseInt(parts[9] ?? "0") || 0;
    }
    return { bytesIn, bytesOut };
  } catch {
    return null;
  }
}

export type SystemMetrics = {
  cpu: { percent: number; model: string; cores: number };
  ram: { percent: number; usedGB: number; totalGB: number };
  disk: { percent: number; usedGB: number; totalGB: number };
  network: { inKBs: number; outKBs: number; available: boolean };
  uptime: number;
  platform: string;
};

export async function getSystemMetrics(): Promise<SystemMetrics> {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  const cpuPercent = getCpuPercent();
  const cpuModel = os.cpus()[0]?.model?.trim() ?? "Unknown";
  const cpuCount = os.cpus().length;

  let diskPercent = 0;
  let diskUsedGB = 0;
  let diskTotalGB = 0;
  try {
    const stats = await statfs(process.cwd());
    const totalBlocks = stats.blocks;
    const freeBlocks = stats.bfree;
    diskTotalGB = (totalBlocks * stats.bsize) / 1024 ** 3;
    diskUsedGB = ((totalBlocks - freeBlocks) * stats.bsize) / 1024 ** 3;
    diskPercent = diskTotalGB > 0 ? Math.round((diskUsedGB / diskTotalGB) * 100) : 0;
  } catch {
    // statfs isn't available on every platform (e.g. Windows dev machines) — degrade gracefully.
  }

  let netInKBs = 0;
  let netOutKBs = 0;
  const netNow = await readProcNetDev();
  const nowTs = Date.now();
  if (netNow && lastNet) {
    const dt = (nowTs - lastNet.ts) / 1000;
    if (dt > 0) {
      netInKBs = Math.round((netNow.bytesIn - lastNet.bytesIn) / dt / 1024);
      netOutKBs = Math.round((netNow.bytesOut - lastNet.bytesOut) / dt / 1024);
    }
  }
  if (netNow) {
    lastNet = { ...netNow, ts: nowTs };
  } else if (!lastNet) {
    lastNet = { bytesIn: 0, bytesOut: 0, ts: nowTs };
  }

  return {
    cpu: { percent: cpuPercent, model: cpuModel, cores: cpuCount },
    ram: {
      percent: Math.round((usedMem / totalMem) * 100),
      usedGB: Math.round((usedMem / 1024 ** 3) * 10) / 10,
      totalGB: Math.round((totalMem / 1024 ** 3) * 10) / 10,
    },
    disk: { percent: diskPercent, usedGB: Math.round(diskUsedGB * 10) / 10, totalGB: Math.round(diskTotalGB * 10) / 10 },
    network: { inKBs: Math.max(0, netInKBs), outKBs: Math.max(0, netOutKBs), available: netNow !== null },
    uptime: Math.floor(os.uptime()),
    platform: os.platform(),
  };
}
