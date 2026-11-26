import { beforeAll, describe, expect, it } from "vitest";
import { Bash } from "../../Bash.js";
import { defineCommand } from "../../custom-commands.js";
import {
  DEADLINE_MS,
  execAndCount,
  GatedFs,
  SCRIPT,
  sleep,
  waitForGatedCall,
} from "../../test-utils/gated-fs.js";

const STILL_RUNNING = `js-exec: filesystem operation still running ${DEADLINE_MS}ms after the script stopped\n`;

/** Runs its arguments as a child the test cancels, reporting it as `timeout` does. */
function cancellable(controller: AbortController) {
  return defineCommand("cancellable", async (args, ctx) => {
    if (!ctx.exec) throw new Error("exec unavailable");
    const result = await ctx.exec(args[0] ?? "", {
      args: args.slice(1),
      cwd: ctx.cwd,
      signal: controller.signal,
    });
    return controller.signal.aborted
      ? { exitCode: 124, stderr: "", stdout: "" }
      : result;
  });
}

describe(
  "js-exec filesystem calls in flight: cancellation and limits",
  {
    timeout: 10_000,
  },
  () => {
    beforeAll(async () => {
      await new Bash({ javascript: true }).exec(`js-exec -c "1"`);
    });

    it.each([
      ["before the guest deadline", false],
      ["while waiting for the call", true],
    ])("does not wait when cancelled %s", async (_when, afterDeadline) => {
      const fs = new GatedFs({ "/out.txt": "old\n" });
      const controller = new AbortController();
      const bash = new Bash({
        fs,
        customCommands: [cancellable(controller)],
        javascript: true,
        executionLimits: {
          maxJsTimeoutMs: afterDeadline ? DEADLINE_MS : 30_000,
        },
      });
      try {
        const run = bash.exec(`cancellable ${SCRIPT}`);
        await waitForGatedCall(fs, run);
        if (afterDeadline) {
          await fs.deadlinePassed;
          await sleep(200);
        }
        controller.abort();
        const result = await run;

        expect(result.stdout).toBe("js-exec exit 124\nold\n");
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
      } finally {
        fs.openGate();
      }
    });

    it.each([
      ["run directly", SCRIPT],
      ["run through ctx.exec", `cancellable ${SCRIPT}`],
    ])("ends the whole execution when the call outlasts another maxJsTimeoutMs, %s", async (_how, script) => {
      const fs = new GatedFs({ "/out.txt": "old\n" });
      const bash = new Bash({
        fs,
        customCommands: [cancellable(new AbortController())],
        javascript: true,
        executionLimits: {
          maxExecutionTimeMs: Number.POSITIVE_INFINITY,
          maxJsTimeoutMs: DEADLINE_MS,
        },
      });
      try {
        const run = execAndCount(bash, fs, script);
        await waitForGatedCall(fs, run);

        expect(await run).toEqual({
          exitCode: 124,
          inFlight: 1,
          stderr: STILL_RUNNING,
          stdout: "",
        });
      } finally {
        fs.openGate();
      }
    });

    it.each([
      [16, STILL_RUNNING.slice(0, 16)],
      [0, ""],
    ])("keeps the diagnostic within a maxOutputSize of %i", async (maxOutputSize, stderr) => {
      const fs = new GatedFs({ "/out.txt": "old\n" });
      const bash = new Bash({
        fs,
        javascript: true,
        executionLimits: {
          maxExecutionTimeMs: Number.POSITIVE_INFINITY,
          maxJsTimeoutMs: DEADLINE_MS,
          maxOutputSize,
        },
      });
      try {
        const run = execAndCount(bash, fs, SCRIPT);
        await waitForGatedCall(fs, run);

        expect(await run).toEqual({
          exitCode: 124,
          inFlight: 1,
          stderr,
          stdout: "",
        });
      } finally {
        fs.openGate();
      }
    });

    it("ends the wait without a caller signal or cleanup bound when the execution deadline falls inside it", async () => {
      const fs = new GatedFs({ "/out.txt": "old\n" });
      const bash = new Bash({
        fs,
        javascript: true,
        executionLimits: {
          maxExecutionTimeMs: DEADLINE_MS + 200,
          maxExtensionCleanupTimeMs: Number.POSITIVE_INFINITY,
          maxJsTimeoutMs: DEADLINE_MS,
        },
      });
      try {
        const run = execAndCount(bash, fs, SCRIPT);
        await waitForGatedCall(fs, run);

        expect(await run).toEqual({
          exitCode: 124,
          inFlight: 1,
          stderr: "bash: js-exec exceeded its execution deadline\n",
          stdout: "",
        });
      } finally {
        fs.openGate();
      }
    });
  },
);
