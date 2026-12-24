export { createSicAiTools } from "./tools.ts";
export type { CreateSicAiToolsOptions, SicToolDefinition } from "./tools.ts";
export {
  assertMainnetOptIn,
  assertWithinTaskCap,
  BASE_MAINNET_CHAIN_ID,
  DEFAULT_MAX_TASK_USDC,
  envFlag,
  isBytes32Hex,
  isHexAddress,
  parseDecimalUnits,
  redactSecrets,
  toJsonSafe,
} from "./safety.ts";

/**
 * Helper config for connecting Vercel AI SDK's MCP client (`@ai-sdk/mcp`)
 * directly to the published `sic-escrow-mcp` stdio server.
 *
 * Defaults to read-only / dry-run and refuses Base mainnet unless SIC_MAINNET=true.
 */
export function buildSicMcpStdioConfig(options: {
  rpcUrl: string;
  escrowAddress: string;
  usdcAddress: string;
  allowWrites?: boolean;
  allowMainnet?: boolean;
  maxTaskUsdc?: string;
  privateKeyEnvName?: string;
}) {
  const env: Record<string, string> = {
    SIC_RPC_URL: options.rpcUrl,
    SIC_ESCROW_ADDRESS: options.escrowAddress,
    SIC_USDC_ADDRESS: options.usdcAddress,
    SIC_MCP_ALLOW_WRITES: options.allowWrites ? "true" : "false",
    SIC_MAINNET: options.allowMainnet ? "true" : "false",
    SIC_MCP_MAX_TASK_USDC: options.maxTaskUsdc ?? "5",
  };
  const keyName = options.privateKeyEnvName ?? "SIC_PRIVATE_KEY";
  if (process.env[keyName]) {
    env.SIC_PRIVATE_KEY = process.env[keyName]!;
  }
  return {
    command: "npx",
    args: ["-y", "sic-escrow-mcp"],
    env,
  };
}
