import { beforeAll, describe, expect, it } from "vitest";
import { Bash } from "../../Bash.js";
import {
  DEADLINE_MS,
  execAndCount,
  GatedFs,
  SCRIPT,
  sleep,
  TIMEOUT_MESSAGE,
  waitForGatedCall,
} from "../../test-utils/gated-fs.js";

describe(
  "js-exec filesystem calls in flight at the guest deadline",
  {
    timeout: 10_000,
  },
  () => {
    beforeAll(async () => {
      await new Bash({ javascript: true }).exec(`js-exec -c "1"`);
    });

    it("finishes the filesystem change before js-exec returns", async () => {
      const fs = new GatedFs({ "/out.txt": "old\n" });
      const bash = new Bash({
        fs,
        javascript: true,
        executionLimits: { maxJsTimeoutMs: DEADLINE_MS },
      });
      try {
        const run = execAndCount(bash, fs, SCRIPT);
        await waitForGatedCall(fs, run);
        await fs.deadlinePassed;
        await sleep(200);
        fs.openGate();

        expect(await run).toEqual({
          exitCode: 0,
          inFlight: 0,
          stderr: TIMEOUT_MESSAGE,
          stdout: "js-exec exit 124\nnew\n",
        });
      } finally {
        fs.openGate();
      }
    });

    it("does not wait for a read", async () => {
      const fs = new GatedFs({ "/out.txt": "old\n" }, "readFileBuffer");
      const bash = new Bash({
        fs,
        javascript: true,
        executionLimits: { maxJsTimeoutMs: DEADLINE_MS },
      });
      try {
        const run = execAndCount(
          bash,
          fs,
          `js-exec -c "fs.readFileSync('/out.txt')"; echo "js-exec exit $?"`,
        );
        await waitForGatedCall(fs, run);

        expect(await run).toEqual({
          exitCode: 0,
          inFlight: 1,
          stderr: TIMEOUT_MESSAGE,
          stdout: "js-exec exit 124\n",
        });
      } finally {
        fs.openGate();
      }
    });

    it("does not hold the process-wide js-exec queue while it waits", async () => {
      const fs = new GatedFs({ "/out.txt": "old\n" });
      const slow = new Bash({
        fs,
        javascript: true,
        executionLimits: { maxJsTimeoutMs: 1000 },
      });
      // Queued behind the slow command, this deadline only holds if the queue
      // slot is released at the slow deadline rather than after the extra
      // wait, which ends 2000 ms after the slow command started.
      const other = new Bash({
        javascript: true,
        executionLimits: { maxJsTimeoutMs: 1500 },
      });
      try {
        const slowRun = slow.exec(SCRIPT);
        await waitForGatedCall(fs, slowRun);
        // The gate opens only after the other instance's js-exec has finished.
        const otherResult = await other.exec(`js-exec -c "console.log('ok')"`);
        fs.openGate();
        const slowResult = await slowRun;

        expect(otherResult).toMatchObject({
          exitCode: 0,
          stderr: "",
          stdout: "ok\n",
        });
        expect(slowResult).toMatchObject({
          exitCode: 0,
          stderr: "js-exec: Execution timeout: exceeded 1000ms limit\n",
          stdout: "js-exec exit 124\nnew\n",
        });
      } finally {
        fs.openGate();
      }
    });

    it("keeps the timeout result when the call rejects with an unprintable value", async () => {
      const fs = new GatedFs({ "/out.txt": "old\n" });
      fs.rejectWith = { value: Object.create(null) };
      const bash = new Bash({
        fs,
        javascript: true,
        executionLimits: { maxJsTimeoutMs: DEADLINE_MS },
      });
      try {
        const run = execAndCount(bash, fs, SCRIPT);
        await waitForGatedCall(fs, run);
        // Reject while js-exec is waiting for the call.
        await fs.deadlinePassed;
        await sleep(200);
        fs.openGate();

        expect(await run).toEqual({
          exitCode: 0,
          inFlight: 0,
          stderr: TIMEOUT_MESSAGE,
          stdout: "js-exec exit 124\nold\n",
        });
      } finally {
        fs.openGate();
      }
    });
  },
);
