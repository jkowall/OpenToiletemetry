#!/usr/bin/env node
// Launcher. Runs the TypeScript sources directly (Node >= 22.18 strips types natively).
process.env.OTM_CLI_ENTRY = '1'
await import('../src/cli.ts')
