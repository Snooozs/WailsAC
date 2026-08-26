/**
 * The command queue between the MCP tools and the game client.
 *
 * Deliberately free of HTTP and MCP concerns: the bridge and the tools both drive this object, and
 * every test can too without opening a socket or launching a game.
 */

export type BridgeCommandKind = "exec" | "state";

export type BridgeCommand = {
  id: string;
  kind: BridgeCommandKind;
  body: string;
};

export type BridgeResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string };

export type ClientInfo = {
  serverId: number;
  endpoint: string;
  at: number;
};

export type BridgeSessionOptions = {
  /** How long a queued command may wait for the client before it is failed. */
  commandTimeoutMs?: number;
  /** How long after its last hello the client still counts as connected. */
  helloTimeoutMs?: number;
  now?: () => number;
};

type PendingCommand = {
  command: BridgeCommand;
  settle: (result: BridgeResult) => void;
  timer: NodeJS.Timeout;
};

const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const DEFAULT_HELLO_TIMEOUT_MS = 10_000;

export class BridgeSession {
  private readonly queue: BridgeCommand[] = [];
  private readonly pending = new Map<string, PendingCommand>();
  private waiting: ((command: BridgeCommand | null) => void) | null = null;
  private lastHello: ClientInfo | null = null;
  private readonly commandTimeoutMs: number;
  private readonly helloTimeoutMs: number;
  private readonly now: () => number;

  constructor(options: BridgeSessionOptions = {}) {
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.helloTimeoutMs = options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  /** The client polls; a hello is what proves anything is listening at all. */
  noteHello(info: ClientInfo): void {
    this.lastHello = info;
  }

  get client(): ClientInfo | null {
    return this.lastHello;
  }

  get connected(): boolean {
    if (!this.lastHello) return false;
    return this.now() - this.lastHello.at <= this.helloTimeoutMs;
  }

  /** Queues a command and resolves once the client answers, or fails on timeout. A tool call must
   * never hang on a client that closed the game. */
  enqueue(command: BridgeCommand): Promise<BridgeResult> {
    return new Promise<BridgeResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.id);
        resolve({ ok: false, error: "bridge_timeout" });
      }, this.commandTimeoutMs);
      timer.unref?.();
      this.pending.set(command.id, { command, settle: resolve, timer });

      const waiting = this.waiting;
      if (waiting) {
        this.waiting = null;
        waiting(command);
        return;
      }
      this.queue.push(command);
    });
  }

  /** Long-poll: returns the next command, or null when nothing arrives in time. */
  take(timeoutMs: number): Promise<BridgeCommand | null> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise<BridgeCommand | null>((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiting === settle) this.waiting = null;
        resolve(null);
      }, timeoutMs);
      timer.unref?.();
      const settle = (command: BridgeCommand | null) => {
        clearTimeout(timer);
        resolve(command);
      };
      this.waiting = settle;
    });
  }

  /** Returns false for an unknown or already settled id rather than throwing: the client is not
   * trusted to only send results we asked for. */
  complete(id: string, result: BridgeResult): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.settle(result);
    return true;
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
