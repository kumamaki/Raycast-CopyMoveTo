import { spawn } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";

const EX_USAGE = 64;
const EX_TEMPFAIL = 75;

// The lockf shipped before macOS 15 may be absent or lack descriptor mode.
const PERL_FLOCK = `
  use Fcntl qw(LOCK_EX LOCK_NB);
  use Time::HiRes qw(CLOCK_MONOTONIC clock_gettime sleep);
  open my $file, '<&=3' or exit 71;
  my $deadline = clock_gettime(CLOCK_MONOTONIC) + $ARGV[0];
  while (!flock($file, LOCK_EX | LOCK_NB)) {
    exit 71 unless $!{EWOULDBLOCK} || $!{EINTR};
    exit 75 if clock_gettime(CLOCK_MONOTONIC) >= $deadline;
    sleep 0.05;
  }
`;

export function createDestinationLock(supportPath: string, timeoutSeconds = 5, lockf = "/usr/bin/lockf") {
  return async function withDestinationLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(supportPath, { recursive: true });
    const file = await open(join(supportPath, "destinations.lock"), "a", 0o600);
    try {
      // BSD flock stays on Node's open file description after the helper exits.
      const timeout = String(timeoutSeconds);
      let status = await runLockCommand(lockf, ["-s", "-t", timeout, "3"], file.fd);
      if (status === null || status === EX_USAGE) {
        status = await runLockCommand("/usr/bin/perl", ["-e", PERL_FLOCK, timeout], file.fd);
      }
      if (status === EX_TEMPFAIL) {
        throw new Error("Another CopyMoveTo command is using destinations. Try again.");
      }
      if (status !== 0) {
        throw new Error(`Could not acquire the destination lock (status ${status ?? "unavailable"}).`);
      }
      return await operation();
    } finally {
      await file.close();
    }
  };
}

function runLockCommand(program: string, args: string[], descriptor: number): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env: {}, stdio: ["ignore", "ignore", "ignore", descriptor] });
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        resolve(null);
      } else {
        reject(new Error("Could not start the destination lock.", { cause: error }));
      }
    });
    child.once("close", (code, signal) => {
      if (code !== null) {
        resolve(code);
      } else {
        reject(new Error(`Destination lock stopped unexpectedly (${signal}).`));
      }
    });
  });
}
