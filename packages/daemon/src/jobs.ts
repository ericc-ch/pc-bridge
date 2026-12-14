import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HashMap from "effect/HashMap";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { DaemonConfig } from "./config.ts";
import {
  type ExecRequest,
  ExecutionFailed,
  InvalidRequest,
  type JobActionRequest,
  type JobId,
  JobNotFound,
  type JobSnapshot,
} from "./schema.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

type Termination =
  | { readonly status: "running" }
  | {
      readonly status: "exited";
      readonly exitCode: number | null;
      readonly signal: string | null;
      readonly endedAt: number;
    };

interface OutputBuffer {
  readonly chunks: ReadonlyArray<Uint8Array>;
  readonly totalBytes: number;
  readonly bufferedBytes: number;
  readonly truncated: boolean;
}

interface TrackedJob {
  readonly jobId: JobId;
  readonly pid: number;
  readonly command: string;
  readonly cwd: string;
  readonly logPath: string;
  readonly startedAt: number;
  readonly handle: ChildProcessSpawner.ChildProcessHandle;
  readonly outputRef: Ref.Ref<OutputBuffer>;
  readonly stateRef: Ref.Ref<Termination>;
  readonly done: Deferred.Deferred<void>;
}

const emptyOutputBuffer: OutputBuffer = {
  chunks: [],
  totalBytes: 0,
  bufferedBytes: 0,
  truncated: false,
};

function appendChunk(
  buffer: OutputBuffer,
  chunk: Uint8Array,
  maxBytes: number,
): OutputBuffer {
  const nextChunks = [...buffer.chunks, chunk];
  let bufferedBytes = buffer.bufferedBytes + chunk.byteLength;
  let truncated = buffer.truncated;
  let dropCount = 0;

  while (bufferedBytes > maxBytes && dropCount < nextChunks.length - 1) {
    const oldest = nextChunks[dropCount];
    if (oldest === undefined) break;
    bufferedBytes -= oldest.byteLength;
    dropCount += 1;
    truncated = true;
  }

  const sliced = dropCount > 0 ? nextChunks.slice(dropCount) : nextChunks;
  if (bufferedBytes > maxBytes && sliced.length === 1) {
    const only = sliced[0];
    if (only !== undefined) {
      const tail = only.subarray(only.byteLength - maxBytes);
      return {
        chunks: [tail],
        totalBytes: buffer.totalBytes + chunk.byteLength,
        bufferedBytes: tail.byteLength,
        truncated: true,
      };
    }
  }

  return {
    chunks: sliced,
    totalBytes: buffer.totalBytes + chunk.byteLength,
    bufferedBytes,
    truncated,
  };
}

function decodeBuffer(buffer: OutputBuffer, maxBytes?: number): string {
  const combined = new Uint8Array(buffer.bufferedBytes);
  let offset = 0;
  for (const chunk of buffer.chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const view =
    maxBytes !== undefined && combined.byteLength > maxBytes
      ? combined.subarray(combined.byteLength - maxBytes)
      : combined;
  return textDecoder.decode(view);
}

const matchExitStatus = Match.type<ChildProcessSpawner.ExitStatus>().pipe(
  Match.tag("Exited", ({ code }) => ({
    exitCode: Number(code),
    signal: null,
  })),
  Match.tag("Signaled", ({ signal }) => ({
    exitCode: null,
    signal,
  })),
  Match.exhaustive,
);

export class JobManager extends Context.Service<JobManager>()(
  "@pc-bridge/daemon/JobManager",
  {
    make: Effect.gen(function* () {
      const config = yield* DaemonConfig;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const daemonScope = yield* Scope.Scope;

      const bootedAt = yield* Clock.currentTimeMillis;
      yield* fs.makeDirectory(config.logDir, { recursive: true });

      const jobsRef = yield* Ref.make(HashMap.empty<JobId, TrackedJob>());
      const seqRef = yield* Ref.make(0);

      const snapshotOf = Effect.fn("JobManager.snapshotOf")(function* (
        job: TrackedJob,
        maxBytes?: number,
      ) {
        const [outputBuffer, state, now] = yield* Effect.all([
          Ref.get(job.outputRef),
          Ref.get(job.stateRef),
          Clock.currentTimeMillis,
        ]);

        const durationMs =
          state.status === "exited"
            ? state.endedAt - job.startedAt
            : now - job.startedAt;

        return {
          jobId: job.jobId,
          pid: job.pid,
          command: job.command,
          cwd: job.cwd,
          status: state.status,
          ...(state.status === "exited" && state.exitCode !== null
            ? { exitCode: state.exitCode }
            : {}),
          ...(state.status === "exited" && state.signal !== null
            ? { signal: state.signal }
            : {}),
          output: decodeBuffer(outputBuffer, maxBytes),
          truncated:
            outputBuffer.truncated ||
            (maxBytes !== undefined && outputBuffer.bufferedBytes > maxBytes),
          logPath: job.logPath,
          startedAt: job.startedAt,
          durationMs,
        } satisfies JobSnapshot;
      });

      const exec = Effect.fn("JobManager.exec")(function* (input: ExecRequest) {
        const startedAt = yield* Clock.currentTimeMillis;
        const seq = yield* Ref.updateAndGet(seqRef, (n) => n + 1);
        const jobId = `job-${startedAt.toString(36)}-${seq}` as JobId;
        const cwd = path.resolve(input.cwd ?? process.cwd());
        const logPath = path.join(config.logDir, `${jobId}.log`);

        const cwdExists = yield* fs.exists(cwd).pipe(
          Effect.mapError(
            (cause) =>
              new InvalidRequest({
                message: `Cannot access cwd ${cwd}: ${cause.message}`,
              }),
          ),
        );
        if (!cwdExists) {
          return yield* new InvalidRequest({
            message: `Working directory does not exist: ${cwd}`,
          });
        }

        const command = ChildProcess.make("bash", ["-lc", input.command], {
          cwd,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        });

        const handle = yield* spawner.spawn(command).pipe(
          Scope.provide(daemonScope),
          Effect.mapError(
            (cause) =>
              new ExecutionFailed({
                message: `Failed to spawn command: ${cause.message}`,
              }),
          ),
        );

        const outputRef = yield* Ref.make(emptyOutputBuffer);
        const stateRef = yield* Ref.make<Termination>({ status: "running" });
        const done = yield* Deferred.make<void>();

        const job: TrackedJob = {
          jobId,
          pid: Number(handle.pid),
          command: input.command,
          cwd,
          logPath,
          startedAt,
          handle,
          outputRef,
          stateRef,
          done,
        };

        yield* Ref.update(jobsRef, HashMap.set(jobId, job));

        const drainOutput = handle.all.pipe(
          Stream.tap((chunk) =>
            Ref.update(outputRef, (buf) =>
              appendChunk(buf, chunk, config.maxOutputBytes),
            ),
          ),
          Stream.run(fs.sink(logPath)),
          Effect.ignore,
        );

        const watchExit = Effect.gen(function* () {
          const exitStatus = yield* handle.exitStatus.pipe(
            Effect.catch(() =>
              Effect.succeed<ChildProcessSpawner.ExitStatus>({
                _tag: "Exited",
                code: ChildProcessSpawner.ExitCode(-1),
              }),
            ),
          );
          const { exitCode, signal } = matchExitStatus(exitStatus);
          const endedAt = yield* Clock.currentTimeMillis;
          yield* Ref.set(stateRef, {
            status: "exited",
            exitCode,
            signal,
            endedAt,
          });
        });

        yield* Effect.all([drainOutput, watchExit], {
          concurrency: "unbounded",
        }).pipe(
          Effect.ensuring(Deferred.succeed(done, undefined)),
          Effect.forkIn(daemonScope),
        );

        const waitMs =
          input.background === true
            ? 0
            : (input.waitMs ?? config.defaultWaitMs);

        if (waitMs > 0) {
          yield* Deferred.await(done).pipe(
            Effect.timeoutOption(Duration.millis(waitMs)),
          );
        }

        return yield* snapshotOf(job);
      });

      const getJob = Effect.fn("JobManager.getJob")(function* (jobId: JobId) {
        const jobs = yield* Ref.get(jobsRef);
        const found = HashMap.get(jobs, jobId);
        if (Option.isNone(found)) {
          return yield* new JobNotFound({ jobId });
        }
        return found.value;
      });

      const act = Effect.fn("JobManager.act")(function* (
        jobId: JobId,
        request: JobActionRequest,
      ) {
        const job = yield* getJob(jobId);

        switch (request.action) {
          case "status":
            return yield* snapshotOf(job);
          case "tail":
            return yield* snapshotOf(job, request.maxBytes);
          case "stdin": {
            const state = yield* Ref.get(job.stateRef);
            if (state.status === "exited") {
              return yield* new InvalidRequest({
                message: `Job ${jobId} has already exited`,
              });
            }
            yield* Stream.make(textEncoder.encode(request.input)).pipe(
              Stream.run(job.handle.stdin),
              Effect.mapError(
                (cause) =>
                  new ExecutionFailed({
                    message: `Failed writing to stdin: ${cause.message}`,
                  }),
              ),
            );
            return yield* snapshotOf(job);
          }
          case "kill": {
            const state = yield* Ref.get(job.stateRef);
            if (state.status === "running") {
              yield* job.handle
                .kill({ killSignal: request.signal ?? "SIGTERM" })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new ExecutionFailed({
                        message: `Failed killing job ${jobId}: ${cause.message}`,
                      }),
                  ),
                );
              yield* Deferred.await(job.done).pipe(
                Effect.timeoutOption(Duration.millis(2_000)),
              );
            }
            return yield* snapshotOf(job);
          }
          default: {
            const _exhaustive: never = request;
            return _exhaustive;
          }
        }
      });

      const list = Effect.fn("JobManager.list")(function* () {
        const jobs = yield* Ref.get(jobsRef);
        const snapshots = yield* Effect.forEach(
          Array.from(HashMap.values(jobs)),
          (job) => snapshotOf(job),
        );
        return snapshots.toSorted((a, b) => b.startedAt - a.startedAt);
      });

      const health = Effect.fn("JobManager.health")(function* () {
        const [jobs, now] = yield* Effect.all([
          Ref.get(jobsRef),
          Clock.currentTimeMillis,
        ]);
        const states = yield* Effect.forEach(
          Array.from(HashMap.values(jobs)),
          (job) => Ref.get(job.stateRef),
        );
        const activeJobs = states.filter((s) => s.status === "running").length;
        return {
          ok: true as const,
          uptimeMs: now - bootedAt,
          activeJobs,
        };
      });

      return { exec, act, list, health };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
