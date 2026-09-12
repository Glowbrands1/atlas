import type { NextConfig } from "next";
import { assertEnv } from "./src/lib/env";

/**
 * a.57 (E2): the environment is checked here, before anything is built.
 *
 * This is the loudest place the check can fail that cannot take production
 * down: a failed build simply does not deploy, and the last good one keeps
 * serving. The same check at request time would be a 500 on every route from
 * a cold start - which is the trap isValidSession was written to avoid, and
 * it is not worth re-introducing one file over.
 *
 * See src/lib/env.ts for what is required and why.
 */
assertEnv(process.env);

const nextConfig: NextConfig = {
  /* config options here */
};

export default nextConfig;
