import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  // Keep the repository's AGENTS.md under project control.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
