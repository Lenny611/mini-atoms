import { existsSync } from "node:fs";

// Next loads .env.local itself. Standalone Node entry points do not.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
