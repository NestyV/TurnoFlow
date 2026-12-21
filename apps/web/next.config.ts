import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@turnoflow/config", "@turnoflow/db", "@turnoflow/domain"],
  serverExternalPackages: ["postgres", "argon2"],
};

export default nextConfig;
