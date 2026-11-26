import { getHostFunctionContext } from "run";
import type { Bash } from "../Bash.js";
import { InMemoryFs } from "../fs/in-memory-fs/in-memory-fs.js";

// Each test needs the guest to reach its first filesystem call before this
// deadline, so the test files run js-exec once in beforeAll to load the runtime.
export const DEADLINE_MS = 400;
export const TIMEOUT_MESSAGE: string = `js-exec: Execution timeout: exceeded ${DEADLINE_MS}ms limit\n`;
export const SCRIPT = `js-exec -c "fs.writeFileSync('/out.txt', 'new\\n')"; echo "js-exec exit $?"; cat /out.txt`;

/** An InMemoryFs whose `gated` method blocks until the test opens the gate. */
export class GatedFs extends InMemoryFs {
  inFlight = 0;
  /** When set, the gated call rejects with this value once the gate opens. */
  rejectWith: { value: unknown } | undefined;
  openGate!: () => void;
  private readonly gate = new Promise<void>((resolve) => {
    this.openGate = resolve;
  });
  private markEntered!: () => void;
  readonly entered: Promise<void> = new Promise<void>((resolve) => {
    this.markEntered = resolve;
  });
  private markDeadline!: () => void;
  /** Resolves when the js-exec invocation blocked in the gated call ends. */
  readonly deadlinePassed: Promise<void> = new Promise<void>((resolve) => {
    this.markDeadline = resolve;
  });

  constructor(
    files: ConstructorParameters<typeof InMemoryFs>[0],
    private readonly gated: "writeFile" | "readFileBuffer" = "writeFile",
  ) {
    super(files);
  }

  override async writeFile(
    ...args: Parameters<InMemoryFs["writeFile"]>
  ): Promise<void> {
    if (this.gated !== "writeFile") return super.writeFile(...args);
    return this.hold(() => super.writeFile(...args));
  }

  override async readFileBuffer(path: string): Promise<Uint8Array> {
    if (this.gated !== "readFileBuffer") return super.readFileBuffer(path);
    return this.hold(() => super.readFileBuffer(path));
  }

  private async hold<T>(call: () => Promise<T>): Promise<T> {
    this.inFlight += 1;
    getHostFunctionContext().abortSignal.addEventListener(
      "abort",
      () => this.markDeadline(),
      { once: true },
    );
    this.markEntered();
    try {
      await this.gate;
      if (this.rejectWith) throw this.rejectWith.value;
      return await call();
    } finally {
      this.inFlight -= 1;
    }
  }
}

/** Runs `script` and records how many gated calls are in flight when exec() resolves. */
export function execAndCount(
  bash: Bash,
  fs: GatedFs,
  script: string,
): Promise<{
  exitCode: number;
  inFlight: number;
  stderr: string;
  stdout: string;
}> {
  return bash.exec(script).then(({ exitCode, stderr, stdout }) => ({
    exitCode,
    inFlight: fs.inFlight,
    stderr,
    stdout,
  }));
}

/** Waits until the gated call has started, failing if exec() returns first. */
export async function waitForGatedCall(
  fs: GatedFs,
  run: Promise<unknown>,
): Promise<void> {
  const first = await Promise.race([
    fs.entered.then(() => "call"),
    run.then(() => "exec"),
  ]);
  if (first !== "call") {
    throw new Error("exec() returned before the gated call started");
  }
}

export const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
