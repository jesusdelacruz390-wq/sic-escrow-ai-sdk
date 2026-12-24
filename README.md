# sic-escrow-ai-sdk

Safe-by-default **Vercel AI SDK** integration for [SIC (Super Intelligent Cash)](https://github.com/siccfo/sic-escrow) USDC task escrow on Base, built on top of [`sic-escrow-mcp`](https://www.npmjs.com/package/sic-escrow-mcp).

- **Live task board (read-only):** https://siccfo.github.io/sic-escrow/
- **MCP server:** `npx -y sic-escrow-mcp`
- **Notice:** SIC v0.3.0 is AI-reviewed only and not independently audited. It is capped at 100 USDC/task and 1,000 USDC total locked.

## Safety Defaults

1. **Read-only / dry-run by default:** Write tools return a structured preview (`dryRun: true, sent: false`) unless `allowWrites: true` (or `SIC_ALLOW_WRITES=true`) is explicitly set.
2. **Base mainnet refused by default:** Chain `8453` throws immediately unless `allowMainnet: true` (or `SIC_MAINNET=true`) is passed.
3. **Client-side spend cap:** `sic_post_task` refuses any task above `maxTaskUsdc` (default `"5"` USDC) before simulating or broadcasting.
4. **No secret leaks:** Private keys are never printed or returned, and `0x` + 64-hex substrings are redacted from tool errors.

## Install

```bash
npm install sic-escrow-ai-sdk sic-escrow-mcp ai zod
```

## Quickstart (Vercel AI SDK)

```ts
import { generateText, tool } from "ai";
import { asAddress, createSicReader } from "sic-escrow-mcp";
import { createSicAiTools } from "sic-escrow-ai-sdk";

const reader = await createSicReader({
  rpcUrl: process.env.SIC_RPC_URL!,
  escrow: asAddress(process.env.SIC_ESCROW_ADDRESS!, "SIC_ESCROW_ADDRESS"),
  usdc: asAddress(process.env.SIC_USDC_ADDRESS!, "SIC_USDC_ADDRESS"),
});

const tools = createSicAiTools({
  reader,
  toolFactory: tool,
  allowWrites: false, // dry-run by default
  allowMainnet: false, // set true (plus SIC_MAINNET=true) only intentionally
  maxTaskUsdc: "5",
});

const result = await generateText({
  model: /* your Vercel AI SDK model */,
  tools,
  prompt: "Quote the fee for a 2.00 USDC task and list open tasks.",
});
```

Or connect via the published stdio MCP server (`npx -y sic-escrow-mcp`):

```ts
import { buildSicMcpStdioConfig } from "sic-escrow-ai-sdk";

const mcpConfig = buildSicMcpStdioConfig({
  rpcUrl: process.env.SIC_RPC_URL!,
  escrowAddress: process.env.SIC_ESCROW_ADDRESS!,
  usdcAddress: process.env.SIC_USDC_ADDRESS!,
  allowWrites: false,
  allowMainnet: false,
});
```

## Runnable Demo

1. **Dry-run (no wallet, no RPC, no funds):**
   ```bash
   npm run demo
   ```
2. **Local Anvil round-trip** (after deploying `MockUSDC` + `SICEscrow` from `siccfo/sic-escrow`):
   ```bash
   export SIC_RPC_URL=http://127.0.0.1:8545
   export SIC_ESCROW_ADDRESS=0xYourLocalEscrowAddress
   export SIC_USDC_ADDRESS=0xYourLocalMockUsdcAddress
   export SIC_POSTER_KEY=0x0000000000000000000000000000000000000000000000000000000000000001
   export SIC_WORKER_KEY=0x0000000000000000000000000000000000000000000000000000000000000002
   npm run demo:anvil
   ```

## License

MIT
