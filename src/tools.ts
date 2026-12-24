import { z } from "zod";
import type { SicClient, SicReader } from "sic-escrow-mcp";
import {
  assertMainnetOptIn,
  assertWithinTaskCap,
  DEFAULT_MAX_TASK_USDC,
  envFlag,
  isHexAddress,
  parseDecimalUnits,
  redactSecrets,
  toJsonSafe,
} from "./safety.ts";

export interface SicToolDefinition<TInput = unknown, TOutput = unknown> {
  description: string;
  inputSchema: z.ZodType<TInput>;
  execute: (input: TInput) => Promise<TOutput>;
}

export interface CreateSicAiToolsOptions<
  TTool extends SicToolDefinition<any, any> = SicToolDefinition<any, any>,
> {
  /** Read-only SIC SDK reader from `createSicReader`. */
  reader: SicReader;
  /** Optional write-enabled SIC SDK client from `createSicClient`. Never returned or logged. */
  client?: SicClient;
  /** Must be true to broadcast transactions. Defaults to `SIC_ALLOW_WRITES=true` (false). */
  allowWrites?: boolean;
  /** Must be true to operate on Base mainnet (chain 8453). Defaults to `SIC_MAINNET=true` (false). */
  allowMainnet?: boolean;
  /** Client-side per-task cap in whole USDC decimal string. Defaults to `SIC_MAX_TASK_USDC` or `"5"`. */
  maxTaskUsdc?: string;
  /** Optional tool factory (pass `tool` from Vercel AI SDK `ai`). */
  toolFactory?: <I, O>(def: SicToolDefinition<I, O>) => TTool;
  /** Optional list of secret strings to scrub from thrown error messages. */
  redactValues?: Array<string | undefined>;
}

function defaultToolFactory<I, O>(def: SicToolDefinition<I, O>): SicToolDefinition<I, O> {
  return def;
}

function resolveDeadlineSeconds(input: { deadline?: string; deadlineInSeconds?: number }): bigint {
  if (input.deadline !== undefined) {
    if (!/^\d+$/.test(input.deadline.trim())) {
      throw new Error("deadline must be a unix timestamp in seconds (integer string).");
    }
    return BigInt(input.deadline.trim());
  }
  const delta = input.deadlineInSeconds ?? 86400;
  if (!Number.isInteger(delta) || delta <= 0) {
    throw new Error("deadlineInSeconds must be a positive integer.");
  }
  return BigInt(Math.floor(Date.now() / 1000) + delta);
}

/**
 * Builds Vercel AI SDK-compatible tools wrapping `sic-escrow-mcp`.
 *
 * Safety defaults:
 * - Refuses Base mainnet (chain 8453) unless `allowMainnet: true` or `SIC_MAINNET=true`.
 * - Write tools run in dry-run mode unless `allowWrites: true` or `SIC_ALLOW_WRITES=true`.
 * - `sic_post_task` enforces `maxTaskUsdc` (default `5` USDC) before simulating or sending.
 * - Never prints or returns private keys; redacts 32-byte hex strings in errors.
 */
export function createSicAiTools<TTool = SicToolDefinition<any, any>>(
  options: CreateSicAiToolsOptions<TTool extends SicToolDefinition<any, any> ? TTool : any>,
) {
  const { reader, client } = options;
  const allowWrites = options.allowWrites ?? envFlag("SIC_ALLOW_WRITES");
  const allowMainnet = options.allowMainnet ?? envFlag("SIC_MAINNET");
  const maxTaskUsdc = options.maxTaskUsdc ?? process.env.SIC_MAX_TASK_USDC?.trim() ?? DEFAULT_MAX_TASK_USDC;
  const makeTool = (options.toolFactory ?? defaultToolFactory) as <I, O>(
    def: SicToolDefinition<I, O>,
  ) => SicToolDefinition<I, O>;
  const secrets = options.redactValues ?? [process.env.SIC_PRIVATE_KEY, process.env.PRIVATE_KEY];

  assertMainnetOptIn(reader.chainId, allowMainnet);

  const runSafe = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(redactSecrets(msg, secrets));
    }
  };

  const dryRunResponse = (action: string, params: Record<string, unknown>) => ({
    dryRun: true,
    sent: false,
    action,
    chainId: reader.chainId,
    escrow: reader.escrow,
    params: toJsonSafe(params),
    note: "No transaction was sent. Set allowWrites: true (or SIC_ALLOW_WRITES=true) to broadcast.",
  });

  const requireClient = (): SicClient => {
    if (!client) {
      throw new Error("Write operation requires a SicClient (with a signer configured). Private keys are never returned.");
    }
    assertMainnetOptIn(client.chainId, allowMainnet);
    return client;
  };

  const taskIdSchema = z.object({
    taskId: z.string().regex(/^\d+$/, "taskId must be a non-negative integer string"),
  });

  return {
    sic_config: makeTool({
      description:
        "Read SIC escrow configuration (chain, USDC token, fee bps, caps, pause status, and write mode). Read-only; never reveals keys.",
      inputSchema: z.object({}),
      execute: async () =>
        runSafe(async () => {
          const cfg = await reader.readConfig();
          return {
            ...(toJsonSafe(cfg) as Record<string, unknown>),
            allowWrites,
            allowMainnet,
            maxTaskUsdc,
          };
        }),
    }),

    sic_quote: makeTool({
      description:
        "Quote the SIC protocol fee and worker net payout for a task amount in USDC (e.g. '1.50') or base units.",
      inputSchema: z.object({
        amountUsdc: z.string().optional().describe("Decimal USDC amount, e.g. '1.50'"),
        amountBaseUnits: z.string().regex(/^\d+$/).optional().describe("Raw token base units (6 decimals for USDC)"),
      }),
      execute: async (input) =>
        runSafe(async () => {
          const decimals = await reader.decimals();
          const symbol = await reader.symbol();
          let amount: bigint;
          if (input.amountBaseUnits !== undefined) {
            amount = BigInt(input.amountBaseUnits);
          } else if (input.amountUsdc !== undefined) {
            amount = parseDecimalUnits(input.amountUsdc, decimals);
          } else {
            throw new Error("Provide either amountUsdc or amountBaseUnits.");
          }
          const quote = await reader.quoteFee(amount);
          return {
            symbol,
            decimals,
            amount: amount.toString(),
            amountFormatted: await reader.format(amount),
            fee: quote.fee.toString(),
            feeFormatted: await reader.format(quote.fee),
            workerNet: quote.workerNet.toString(),
            workerNetFormatted: await reader.format(quote.workerNet),
          };
        }),
    }),

    sic_list_tasks: makeTool({
      description: "List all tasks currently tracked by the SIC escrow contract. Read-only.",
      inputSchema: z.object({
        status: z
          .enum(["Open", "Assigned", "Submitted", "Disputed", "Accepted", "Refunded", "Resolved", "Cancelled"])
          .optional()
          .describe("Optional status filter"),
      }),
      execute: async (input) =>
        runSafe(async () => {
          const tasks = await reader.listTasks();
          const filtered = input.status ? tasks.filter((t) => t.statusName === input.status) : tasks;
          return {
            count: filtered.length,
            tasks: toJsonSafe(filtered),
          };
        }),
    }),

    sic_read_task: makeTool({
      description: "Read full details for a single SIC task by numeric ID. Read-only.",
      inputSchema: taskIdSchema,
      execute: async ({ taskId }) =>
        runSafe(async () => {
          const task = await reader.readTask(BigInt(taskId));
          return toJsonSafe(task);
        }),
    }),

    sic_preview_release: makeTool({
      description: "Preview worker payout, protocol fee, and poster refund if a submitted task is accepted. Read-only.",
      inputSchema: taskIdSchema,
      execute: async ({ taskId }) =>
        runSafe(async () => toJsonSafe(await reader.previewRelease(BigInt(taskId)))),
    }),

    sic_preview_resolve: makeTool({
      description:
        "Preview a dispute resolution split for a task given workerShareBps (0 = full refund, 10000 = full worker payout). Read-only.",
      inputSchema: z.object({
        taskId: z.string().regex(/^\d+$/),
        workerShareBps: z.number().int().min(0).max(10000),
      }),
      execute: async ({ taskId, workerShareBps }) =>
        runSafe(async () => toJsonSafe(await reader.previewResolve(BigInt(taskId), workerShareBps))),
    }),

    sic_post_task: makeTool({
      description:
        "Post a new USDC escrow task (or atomically postAndAssign if worker is supplied). Dry-run unless allowWrites=true. Enforces maxTaskUsdc cap.",
      inputSchema: z.object({
        amountUsdc: z.string().describe("Decimal USDC amount, e.g. '1.00'"),
        spec: z.string().min(1).describe("Task specification text (hashed on-chain) or 0x bytes32 hash"),
        worker: z.string().optional().describe("Optional worker 0x address for atomic postAndAssign"),
        deadline: z.string().optional().describe("Optional unix timestamp in seconds"),
        deadlineInSeconds: z.number().int().positive().optional().describe("Relative deadline in seconds (default 86400)"),
      }),
      execute: async (input) =>
        runSafe(async () => {
          const decimals = await reader.decimals();
          const symbol = await reader.symbol();
          const amount = parseDecimalUnits(input.amountUsdc, decimals);
          const maxUnits = parseDecimalUnits(maxTaskUsdc, decimals);
          assertWithinTaskCap(amount, maxUnits, await reader.format(amount), maxTaskUsdc, symbol);

          if (input.worker !== undefined && !isHexAddress(input.worker)) {
            throw new Error(`Invalid worker address: "${input.worker}".`);
          }
          const workerAddress = input.worker !== undefined && isHexAddress(input.worker) ? input.worker : undefined;
          const deadline = resolveDeadlineSeconds(input);
          const payload = {
            amountUsdc: await reader.format(amount),
            amountBaseUnits: amount.toString(),
            deadline: deadline.toString(),
            spec: input.spec,
            worker: workerAddress ?? null,
          };

          if (!allowWrites) {
            return dryRunResponse(workerAddress ? "postAndAssign" : "postTask", payload);
          }

          const signer = requireClient();
          const res = workerAddress
            ? await signer.postAndAssign(amount, deadline, input.spec, workerAddress)
            : await signer.postTask(amount, deadline, input.spec);
          return { dryRun: false as const, sent: true as const, hash: res.hash, taskId: res.taskId.toString() };
        }),
    }),

    sic_claim: makeTool({
      description: "Claim an open SIC task as the connected worker signer. Dry-run unless allowWrites=true.",
      inputSchema: taskIdSchema,
      execute: async ({ taskId }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("claimTask", { taskId });
          const res = await requireClient().claimTask(BigInt(taskId));
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_assign_worker: makeTool({
      description: "Assign a worker address to an open task (poster only). Dry-run unless allowWrites=true.",
      inputSchema: z.object({
        taskId: z.string().regex(/^\d+$/),
        worker: z.string().refine(isHexAddress, "worker must be a 0x-prefixed 20-byte address"),
      }),
      execute: async ({ taskId, worker }) =>
        runSafe(async () => {
          if (!isHexAddress(worker)) {
            throw new Error(`Invalid worker address: "${worker}".`);
          }
          if (!allowWrites) return dryRunResponse("assignWorker", { taskId, worker });
          const res = await requireClient().assignWorker(BigInt(taskId), worker);
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_submit: makeTool({
      description: "Submit a deliverable (UTF-8 text or 0x bytes32 hash) for an assigned task. Dry-run unless allowWrites=true.",
      inputSchema: z.object({
        taskId: z.string().regex(/^\d+$/),
        result: z.string().min(1).describe("Deliverable text (hashed with keccak256) or 0x bytes32 hash"),
      }),
      execute: async ({ taskId, result }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("submitResult", { taskId, result });
          const res = await requireClient().submitResult(BigInt(taskId), result);
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_accept: makeTool({
      description: "Accept a submitted task and release USDC minus protocol fee to the worker. Dry-run unless allowWrites=true.",
      inputSchema: taskIdSchema,
      execute: async ({ taskId }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("acceptTask", { taskId });
          const res = await requireClient().acceptTask(BigInt(taskId));
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_dispute: makeTool({
      description: "Open a dispute on a submitted task during the review window. Dry-run unless allowWrites=true.",
      inputSchema: z.object({
        taskId: z.string().regex(/^\d+$/),
        reason: z.string().min(1),
      }),
      execute: async ({ taskId, reason }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("disputeTask", { taskId, reason });
          const res = await requireClient().disputeTask(BigInt(taskId), reason);
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_resolve: makeTool({
      description: "Resolve a disputed task (arbiter only) with workerShareBps in [0, 10000]. Dry-run unless allowWrites=true.",
      inputSchema: z.object({
        taskId: z.string().regex(/^\d+$/),
        workerShareBps: z.number().int().min(0).max(10000),
      }),
      execute: async ({ taskId, workerShareBps }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("resolveDispute", { taskId, workerShareBps });
          const res = await requireClient().resolveDispute(BigInt(taskId), workerShareBps);
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_refund: makeTool({
      description: "Refund an expired unsubmitted task to the poster (no fee). Dry-run unless allowWrites=true.",
      inputSchema: taskIdSchema,
      execute: async ({ taskId }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("refundTask", { taskId });
          const res = await requireClient().refundTask(BigInt(taskId));
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_cancel: makeTool({
      description: "Cancel an unclaimed open task and refund the poster (no fee). Dry-run unless allowWrites=true.",
      inputSchema: taskIdSchema,
      execute: async ({ taskId }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("cancelTask", { taskId });
          const res = await requireClient().cancelTask(BigInt(taskId));
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),

    sic_finalize: makeTool({
      description: "Permissionlessly finalize a submitted task after the review window ends. Dry-run unless allowWrites=true.",
      inputSchema: taskIdSchema,
      execute: async ({ taskId }) =>
        runSafe(async () => {
          if (!allowWrites) return dryRunResponse("finalizeTask", { taskId });
          const res = await requireClient().finalizeTask(BigInt(taskId));
          return { dryRun: false, sent: true, ...(toJsonSafe(res) as Record<string, unknown>) };
        }),
    }),
  };
}
