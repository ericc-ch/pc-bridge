import {
  array,
  boolean,
  decodeJson,
  defineApp,
  defineProvider,
  literal,
  mutation,
  number,
  object,
  plain,
  query,
  router,
  secrets,
  string,
} from "apps";
import type { Infer, MutationContext, QueryContext } from "apps";
import { approveShellExec } from "./approval.js";

const pcBridge = defineProvider({
  name: "PC Bridge",
  hosts: ["*.ericc.ch"],
  auth: {
    credentials: secrets({
      label: "PC Bridge tunnel & daemon credentials",
      fields: object({
        baseUrl: plain(
          string({
            minLength: 1,
            description: "Tunnel origin URL, e.g. https://pc.ericc.ch",
          }),
        ),
        daemonToken: string({
          minLength: 1,
          description: "Bearer token checked by the local PC daemon",
        }),
        cfAccessClientId: string({
          minLength: 1,
          description: "Cloudflare Access Service Token Client ID",
        }),
        cfAccessClientSecret: string({
          minLength: 1,
          description: "Cloudflare Access Service Token Client Secret",
        }),
      }),
    }),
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
  jobs: array(jobSnapshotSchema),
});

const healthSchema = object({
  ok: literal(true),
  uptimeMs: number(),
  activeJobs: number(),
});

const daemonMediaSchema = object({
  path: string(),
  mimeType: string(),
  bytes: number(),
  data: string(),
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

function daemonHeaders(
  fields: QCtx["user"]["accounts"]["pcBridge"]["fields"],
): Record<string, string> {
  return {
    Authorization: `Bearer ${fields.daemonToken}`,
    "CF-Access-Client-Id": fields.cfAccessClientId,
    "CF-Access-Client-Secret": fields.cfAccessClientSecret,
    "Content-Type": "application/json",
  };
}

function daemonUrl(baseUrl: string, path: string): string {
  const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  return `${trimmed}${path}`;
}

const execTool = mutation(
  {
    description:
      "Run a bash command on the PC. Waits up to waitMs (default 15000) and automatically detaches into a tracked background job if still running, or detaches immediately when background is true.",
    input: object({
      command: string({
        minLength: 1,
        description: "Bash command to execute via `bash -lc`.",
      }),
      cwd: string({
        minLength: 1,
        description: "Optional working directory on the PC.",
      }).optional(),
      waitMs: number({
        description:
          "Milliseconds to wait before detaching into a background job. Use 0 with background: true for immediate async execution.",
      }).optional(),
      background: boolean({
        description: "If true, return immediately with a running jobId.",
      }).optional(),
    }),
    output: jobSnapshotSchema,
    approval: approveShellExec,
  },
  async (ctx: MCtx, input) => {
    const { fields } = ctx.user.accounts.pcBridge;
    const response = await ctx.fetch(daemonUrl(fields.baseUrl, "/exec"), {
      method: "POST",
      headers: daemonHeaders(fields),
      body: JSON.stringify(input),
    });
    return decodeJson(response, jobSnapshotSchema);
  },
);

const jobTool = mutation(
  {
    description:
      "Inspect, tail output from, send stdin to, or kill a running or completed shell job.",
    input: object({
      jobId: string({ minLength: 1, description: "Job ID returned by shell.exec." }),
      action: string({
        description: 'One of "status", "tail", "stdin", or "kill".',
      }),
      maxBytes: number({
        description: 'Maximum trailing bytes to return for action "tail".',
      }).optional(),
      input: string({
        description: 'Text to write to stdin for action "stdin".',
      }).optional(),
      signal: string({
        description: 'Signal for action "kill": "SIGTERM", "SIGKILL", or "SIGINT".',
      }).optional(),
    }),
    output: jobSnapshotSchema,
  },
  async (ctx: MCtx, input) => {
    const { fields } = ctx.user.accounts.pcBridge;
    const payload =
      input.action === "tail"
        ? { action: "tail", ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}) }
        : input.action === "stdin"
          ? { action: "stdin", input: input.input ?? "" }
          : input.action === "kill"
            ? { action: "kill", ...(input.signal !== undefined ? { signal: input.signal } : {}) }
            : { action: "status" };

    const response = await ctx.fetch(
      daemonUrl(fields.baseUrl, `/jobs/${encodeURIComponent(input.jobId)}`),
      {
        method: "POST",
        headers: daemonHeaders(fields),
        body: JSON.stringify(payload),
      },
    );
    return decodeJson(response, jobSnapshotSchema);
  },
);

const jobsTool = query(
  {
    description: "List tracked shell jobs on the PC, newest first.",
    input: object({}),
    output: jobListSchema,
  },
  async (ctx: QCtx) => {
    const { fields } = ctx.user.accounts.pcBridge;
    const response = await ctx.fetch(daemonUrl(fields.baseUrl, "/jobs"), {
      method: "GET",
      headers: daemonHeaders(fields),
    });
    return decodeJson(response, jobListSchema);
  },
);

const readMediaTool = query(
  {
    description:
      "Read a media file (image, audio, PDF, etc.) from the PC. Images are returned as native MCP image content.",
    input: object({
      path: string({
        minLength: 1,
        description: "Absolute or relative file path on the PC.",
      }),
    }),
    output: readMediaOutputSchema,
  },
  async (ctx: QCtx, { path }): Promise<ReadMediaOutput> => {
    const { fields } = ctx.user.accounts.pcBridge;
    const response = await ctx.fetch(daemonUrl(fields.baseUrl, "/media"), {
      method: "POST",
      headers: daemonHeaders(fields),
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

const healthTool = query(
  {
    description: "Check whether the PC bridge daemon is reachable and healthy.",
    input: object({}),
    output: healthSchema,
  },
  async (ctx: QCtx) => {
    const { fields } = ctx.user.accounts.pcBridge;
    const response = await ctx.fetch(daemonUrl(fields.baseUrl, "/health"), {
      method: "GET",
      headers: daemonHeaders(fields),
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
        health: healthTool,
      },
      {
        title: "PC Shell",
        description: "Minimal bash + job + media bridge to the user's PC.",
        instructions:
          "Read the packaged `pc` skill before running commands. Prefer batching multi-step work into short scripts and detaching long-running commands with background: true.",
      },
    ),
  }),
});
