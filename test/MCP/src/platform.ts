import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

/**
 * Everything that only works on Windows lives here.
 *
 * FiveM has no Linux client, and this repository is developed on Linux, so the rest of the code
 * must never touch the OS directly - otherwise nothing could be tested without a game. Each action
 * is overridable, which is also how the tests inject fakes.
 */

const execFileAsync = promisify(execFile);

// host:port, nothing else. This string ends up in a URL handed to the shell.
const ENDPOINT = /^[A-Za-z0-9.\-]{1,253}:\d{1,5}$/;

export function connectUrl(endpoint: string): string {
  if (!ENDPOINT.test(endpoint)) throw new Error(`invalid_endpoint:${endpoint}`);
  return `fivem://connect/${endpoint}`;
}

// Current FiveM builds write one CitizenFX_log_<timestamp>.log per launch instead of a single
// CitizenFX.log. The timestamp is fixed-width, so the last name in sort order is the newest run.
const ROTATED_LOG = /^CitizenFX_log_.+\.log$/;

export function newestLogIn(dir: string, readdir: (target: string) => string[] = readdirSync): string | null {
  let entries: string[];
  try {
    entries = readdir(dir);
  } catch {
    // No logs directory means the client has never run here.
    return null;
  }
  const rotated = entries.filter((name) => ROTATED_LOG.test(name)).sort();
  const newest = rotated[rotated.length - 1];
  return newest === undefined ? null : path.join(dir, newest);
}

export type Platform = {
  launch(url: string): Promise<void>;
  logPath(): string;
  screenshot(outPath: string): Promise<void>;
};

export type PlatformOverrides = Partial<Platform> & { isWindows?: boolean };

export function createPlatform(overrides: PlatformOverrides = {}): Platform {
  const isWindows = overrides.isWindows ?? process.platform === "win32";

  const launch: Platform["launch"] = overrides.launch ?? (async (url) => {
    if (!isWindows) throw new Error("platform_unsupported:launch");
    if (!url.startsWith("fivem://")) throw new Error("invalid_launch_url");
    // Handing the URL to cmd makes FiveM refuse with "This application should be launched
    // directly from the shell or a web browser": it inspects who started it. Going through
    // explorer puts the shell in that position, which is also what a browser click does.
    try {
      await execFileAsync("explorer.exe", [url]);
    } catch (error) {
      // explorer reports a non-zero exit code even when it handed the URL over successfully, so
      // only a failure to run explorer itself is real.
      const code = (error as NodeJS.ErrnoException).code;
      if (typeof code === "string") throw new Error("launch_failed:" + code);
    }
  });

  const logPath: Platform["logPath"] = overrides.logPath ?? (() => {
    if (!isWindows) throw new Error("platform_unsupported:logPath");
    const base = process.env.LOCALAPPDATA;
    if (!base) throw new Error("missing_localappdata");
    const dir = path.join(base, "FiveM", "FiveM.app", "logs");
    // Falling back to the old fixed name keeps older clients working, and gives the tail a path to
    // wait on when the logs directory is still empty.
    return newestLogIn(dir) ?? path.join(dir, "CitizenFX.log");
  });

  const screenshot: Platform["screenshot"] = overrides.screenshot ?? (async (outPath) => {
    if (!isWindows) throw new Error("platform_unsupported:screenshot");
    // Grabs the whole primary screen rather than a specific window: FiveM runs fullscreen in
    // practice, and window-targeted capture returns black for a Direct3D swap chain anyway.
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;",
      "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;",
      "$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;",
      "$g=[System.Drawing.Graphics]::FromImage($bmp);",
      "$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);",
      `$bmp.Save('${outPath.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Png);`,
    ].join(" ");
    await execFileAsync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]);
  });

  return { launch, logPath, screenshot };
}
