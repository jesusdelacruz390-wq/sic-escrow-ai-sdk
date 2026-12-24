export type HexString = `0x${string}`;

export const BASE_MAINNET_CHAIN_ID = 8453;
export const DEFAULT_MAX_TASK_USDC = "5";

const PRIVATE_KEY_PATTERN = /0x[a-fA-F0-9]{64}/g;

/**
 * Redacts any 32-byte hex string that could be a raw private key before
 * messages leave the tool boundary.
 */
export function redactSecrets(input: string, knownSecrets: Array<string | undefined> = []): string {
  let output = input;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 8) {
      output = output.split(secret).join("[REDACTED]");
    }
  }
  return output.replace(PRIVATE_KEY_PATTERN, "[REDACTED_HEX_64]");
}

/**
 * Reads an environment boolean flag (`1`, `true`, `yes` case-insensitive).
 */
export function envFlag(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[name]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

/**
 * Rejects Base mainnet (chain 8453) unless `allowMainnet` (or `SIC_MAINNET=true`)
 * is explicitly set.
 */
export function assertMainnetOptIn(
  chainId: number,
  allowMainnet: boolean = envFlag("SIC_MAINNET"),
): void {
  if (chainId === BASE_MAINNET_CHAIN_ID && !allowMainnet) {
    throw new Error(
      "Refusing Base mainnet (chain 8453) without explicit opt-in. Set allowMainnet: true or SIC_MAINNET=true.",
    );
  }
}

/**
 * Parses a decimal USDC string (up to `decimals` fractional digits) into base units.
 * Avoids floating-point rounding errors.
 */
export function parseDecimalUnits(value: string, decimals: number): bigint {
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid decimal amount: "${value}". Use a non-negative decimal string like "1.25".`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  if (frac.length > decimals) {
    throw new Error(`Amount "${value}" exceeds ${decimals} decimal places.`);
  }
  const padded = frac.padEnd(decimals, "0");
  return BigInt(whole + padded);
}

/**
 * Enforces the client-side per-task spend cap before sending or simulating a post.
 */
export function assertWithinTaskCap(
  amount: bigint,
  maxTaskUnits: bigint,
  formattedAmount: string,
  formattedCap: string,
  symbol = "USDC",
): void {
  if (amount <= 0n) {
    throw new Error("Task amount must be greater than zero.");
  }
  if (amount > maxTaskUnits) {
    throw new Error(
      `Refusing task of ${formattedAmount} ${symbol}. Exceeds configured per-task limit of ${formattedCap} ${symbol}.`,
    );
  }
}

/**
 * Converts a TaskView or nested result object containing bigints into JSON-safe values.
 */
export function toJsonSafe<T>(value: T): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((item) => toJsonSafe(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = toJsonSafe(v);
    }
    return out;
  }
  return value;
}

/**
 * Validates a 0x-prefixed Ethereum address format.
 */
export function isHexAddress(value: string): value is `0x${string}` {
  return /^0x[a-fA-F0-9]{40}$/.test(value);
}

export function isBytes32Hex(value: string): value is HexString {
  return /^0x[a-fA-F0-9]{64}$/.test(value);
}
