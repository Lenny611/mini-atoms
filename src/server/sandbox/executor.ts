import { SandboxError } from "./protocol";
import { checkRuntime } from "./runtime";

// Static release check only. Never treat an incomplete service as a successful build.
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== "--check")
    throw new SandboxError("configuration");
  for (const framework of ["react", "vue3"] as const)
    await checkRuntime("sandbox", framework);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof SandboxError ? error.reason : "unknown");
    process.exitCode = 1;
  });
}
