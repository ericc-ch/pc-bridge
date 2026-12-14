import {
  array,
  bearer,
  boolean,
  decodeJson,
  defineApp,
  defineProvider,
  literal,
  mutation,
  number,
  oauth2,
  object,
  query,
  router,
  string,
} from "apps";
import type { Infer, MutationContext, QueryContext } from "apps";
import { approveJobAction, approveShellExec } from "./approval.js";

const PC_BRIDGE_URL = "https://pc.ericc.ch";
const VALID_ACTIONS = new Set(["status", "tail", "stdin", "eof", "kill"]);
const VALID_SIGNALS = new Set(["SIGTERM", "SIGKILL", "SIGINT"]);

const healthSchema = object({
  ok: literal(true),
  uptimeMs: number(),
  activeJobs: number(),
});

const pcBridge = defineProvider({
  name: "PC Bridge",
  hosts: ["pc.ericc.ch"],
  auth: {
    oauth: oauth2({
      discover: PC_BRIDGE_URL,
      request: ({ access_token }) => bearer(access_token),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(`${PC_BRIDGE_URL}/health`, {
      signal,
      headers: account.headers(),
    });
    await decodeJson(response, healthSchema);
  },
});

const requirements = {
  user: {
    accounts: {
      pcBridge,
    },
  },
};

type QCtx = QueryContext<typeof requirements>;
type MCtx = MutationContext<typeof requirements>;

const jobSummarySchema = object({
  jobId: string(),
  pid: number(),
  command: string(),
  cwd: string(),
  status: string(),
  exitCode: number().optional(),
  signal: string().optional(),
  logPath: string(),
  startedAt: number(),
  durationMs: number(),
});

const jobSnapshotSchema = object({
  jobId: string(),
  pid: number(),
  command: string(),
  cwd: string(),
  status: string(),
  exitCode: number().optional(),
  signal: string().optional(),
  output: string(),
  truncated: boolean(),
  logPath: string(),
  startedAt: number(),
  durationMs: number(),
});

const jobListSchema = object({
  jobs: array(jobSummarySchema),
});

const daemonMediaSchema = object({
  path: string(),
  mimeType: string(),
  bytes: number(),
  data: string(),
});

const daemonDownloadSchema = object({
  token: string(),
  path: string(),
  filename: string(),
  mimeType: string(),
  bytes: number(),
  expiresAt: number(),
});

const mintDownloadOutputSchema = object({
  url: string(),
  path: string(),
  filename: string(),
  mimeType: string(),
  bytes: number(),
  expiresAt: number(),
});

// https://modelcontextprotocol.io/specification/2025-06-18/server/tools#image-content
const imageContentSchema = object({
  type: literal("image"),
  data: string(),
  mimeType: string(),
});

const readMediaOutputSchema = object({
  path: string(),
  mimeType: string(),
  bytes: number(),
  image: imageContentSchema.optional(),
  data: string().optional(),
});

type ReadMediaOutput = Infer<typeof readMediaOutputSchema>;

function jsonHeaders(ctx: QCtx | MCtx): Record<string, string> {
  return {
    ...ctx.user.accounts.pcBridge.headers(),
    "Content-Type": "application/json",
  };
}

const execTool = mutation(
  {
    description:
      "Run a bash command on the PC. Waits up to waitMs (default 15000, max 60000) and automatically detaches into a tracked background job if still running, or detaches immediately when background is true.",
    input: object({
      command: string({
        minLength: 1,
        description: "Bash command to execute via `bash -lc`.",
      }),
      cwd: string({
        minLength: 1,
        description: "Optional working directory on the PC (defaults to $HOME).",
      }).optional(),
      waitMs: number({
        description:
          "Milliseconds to wait before detaching (clamped to 60000). Use 0 with background: true for immediate async execution.",
      }).optional(),
      background: boolean({
        description: "If true, return immediately with a running jobId.",
      }).optional(),
      interactive: boolean({
        description:
          "If true, keep stdin open for shell.job stdin/eof actions. Defaults to false (stdin ignored).",
      }).optional(),
    }),
    output: jobSnapshotSchema,
    approval: approveShellExec,
  },
  async (ctx: MCtx, input) => {
    const response = await ctx.fetch(`${PC_BRIDGE_URL}/exec`, {
      method: "POST",
      headers: jsonHeaders(ctx),
      body: JSON.stringify(input),
    });
    return decodeJson(response, jobSnapshotSchema);
  },
);

const jobTool = mutation(
  {
    description:
      "Inspect, tail output from, send stdin/eof to, or kill a running or completed shell job.",
    input: object({
      jobId: string({ minLength: 1, description: "Job ID returned by shell.exec." }),
      action: string({
        description: 'One of "status", "tail", "stdin", "eof", or "kill".',
      }),
      maxBytes: number({
        description: 'Maximum trailing bytes to return for action "tail".',
      }).optional(),
      input: string({
        description: 'Text to write to stdin for action "stdin" (requires interactive: true).',
      }).optional(),
      signal: string({
        description: 'Signal for action "kill": "SIGTERM", "SIGKILL", or "SIGINT".',
      }).optional(),
    }),
    output: jobSnapshotSchema,
    approval: approveJobAction,
  },
  async (ctx: MCtx, input) => {
    if (!VALID_ACTIONS.has(input.action)) {
      throw new Error(
        `Invalid action "${input.action}". Expected one of: status, tail, stdin, eof, kill.`,
      );
    }
    if (input.signal !== undefined && !VALID_SIGNALS.has(input.signal)) {
      throw new Error(
        `Invalid signal "${input.signal}". Expected one of: SIGTERM, SIGKILL, SIGINT.`,
      );
    }

    const payload =
      input.action === "tail"
        ? {
            action: "tail",
            ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
          }
        : input.action === "stdin"
          ? { action: "stdin", input: input.input ?? "" }
          : input.action === "eof"
            ? { action: "eof" }
            : input.action === "kill"
              ? {
                  action: "kill",
                  ...(input.signal !== undefined ? { signal: input.signal } : {}),
                }
              : { action: "status" };

    const response = await ctx.fetch(
      `${PC_BRIDGE_URL}/jobs/${encodeURIComponent(input.jobId)}`,
      {
        method: "POST",
        headers: jsonHeaders(ctx),
        body: JSON.stringify(payload),
      },
    );
    return decodeJson(response, jobSnapshotSchema);
  },
);

const jobsTool = query(
  {
    description: "List tracked shell job summaries on the PC, newest first.",
    input: object({}),
    output: jobListSchema,
  },
  async (ctx: QCtx) => {
    const response = await ctx.fetch(`${PC_BRIDGE_URL}/jobs`, {
      method: "GET",
      headers: ctx.user.accounts.pcBridge.headers(),
    });
    return decodeJson(response, jobListSchema);
  },
);

const readMediaTool = query(
  {
    description:
      "Read an image or PDF file from the PC (hidden dotfiles and system directories are blocked). Images are returned as native MCP image content.",
    input: object({
      path: string({
        minLength: 1,
        description: "Absolute or relative path to an image or PDF on the PC.",
      }),
    }),
    output: readMediaOutputSchema,
  },
  async (ctx: QCtx, { path }): Promise<ReadMediaOutput> => {
    const response = await ctx.fetch(`${PC_BRIDGE_URL}/media`, {
      method: "POST",
      headers: jsonHeaders(ctx),
      body: JSON.stringify({ path }),
    });
    const media = await decodeJson(response, daemonMediaSchema);

    if (media.mimeType.startsWith("image/")) {
      return {
        path: media.path,
        mimeType: media.mimeType,
        bytes: media.bytes,
        image: {
          type: "image",
          data: media.data,
          mimeType: media.mimeType,
        },
      };
    }

    return {
      path: media.path,
      mimeType: media.mimeType,
      bytes: media.bytes,
      data: media.data,
    };
  },
);

const mintDownloadTool = mutation(
  {
    description:
      "Mint a short-lived, single-use HTTPS download URL for a regular file on the PC (hidden dotfiles and system directories are blocked). The URL expires after ttlSeconds (default 60, max 300) and burns on the first GET.",
    input: object({
      path: string({
        minLength: 1,
        description: "Absolute or relative path to a regular file on the PC.",
      }),
      ttlSeconds: number({
        description: "Optional expiry in seconds (clamped to 5-300, default 60).",
      }).optional(),
    }),
    output: mintDownloadOutputSchema,
  },
  async (ctx: MCtx, input) => {
    const response = await ctx.fetch(`${PC_BRIDGE_URL}/downloads`, {
      method: "POST",
      headers: jsonHeaders(ctx),
      body: JSON.stringify(input),
    });
    const minted = await decodeJson(response, daemonDownloadSchema);
    return {
      url: `${PC_BRIDGE_URL}/dl/${minted.token}`,
      path: minted.path,
      filename: minted.filename,
      mimeType: minted.mimeType,
      bytes: minted.bytes,
      expiresAt: minted.expiresAt,
    };
  },
);

const healthTool = query(
  {
    description: "Check whether the PC bridge daemon is reachable and healthy.",
    input: object({}),
    output: healthSchema,
  },
  async (ctx: QCtx) => {
    const response = await ctx.fetch(`${PC_BRIDGE_URL}/health`, {
      method: "GET",
      headers: ctx.user.accounts.pcBridge.headers(),
    });
    return decodeJson(response, healthSchema);
  },
);

export default defineApp(requirements, {
  tools: router({
    shell: router(
      {
        exec: execTool,
        job: jobTool,
        jobs: jobsTool,
        readMedia: readMediaTool,
        mintDownload: mintDownloadTool,
        health: healthTool,
      },
      {
        title: "PC Shell",
        description: "Minimal bash + job + media + one-time download bridge to the user's PC.",
        instructions:
          "Read the packaged `pc` skill before running commands. Prefer batching multi-step work into short scripts and detaching long-running commands with background: true.",
      },
    ),
  }),
});
