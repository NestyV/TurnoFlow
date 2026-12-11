import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@turnoflow/config", "@turnoflow/db", "@turnoflow/domain"],
  serverExternalPackages: ["postgres"],
};

export default nextConfig;
