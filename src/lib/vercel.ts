/**
 * Vercel bridge — lets ATLAS deploy her own website.
 *
 * Used until (and alongside) the GitHub↔Vercel auto-deploy integration:
 * pulls a full tree from GitHub at a ref and creates a Vercel deployment
 * from it. Requires VERCEL_TOKEN (+ project/team ids) in env; degrades
 * gracefully when absent.
 */

const API = "https://api.vercel.com";
// No hardcoded fallbacks: the starter kit shipped someone else's project/team
// ids here, which would silently aim ATLAS's token at a foreign project.
const PROJECT = process.env.VERCEL_PROJECT_ID ?? "";
const TEAM = process.env.VERCEL_TEAM_ID ?? "";

export function deployAvailable(): boolean {
  return Boolean(process.env.VERCEL_TOKEN && PROJECT);
}

async function vc<T>(path: string, payload?: unknown): Promise<T> {
  const token = process.env.VERCEL_TOKEN;
  if (!token) throw new Error("VERCEL_TOKEN is not configured");
  if (!PROJECT) throw new Error("VERCEL_PROJECT_ID is not configured");
  const sep = path.includes("?") ? "&" : "?";
  const teamQs = TEAM ? `${sep}teamId=${TEAM}` : "";
  const res = await fetch(`${API}${path}${teamQs}`, {
    method: payload !== undefined ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Vercel ${res.status} on ${path}: ${body.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

/** Deploy the repo tree at `ref` to Vercel. target "production" or "preview". */
export async function deployRef(
  ref: string,
  target: "production" | "preview",
  fetchTree: () => Promise<{ file: string; data: string; encoding: "base64" }[]>
) {
  const files = await fetchTree();
  const dep = await vc<{ id: string; url: string }>(
    `/v13/deployments?skipAutoDetectionConfirmation=1`,
    {
      name: "atlas",
      project: PROJECT,
      target: target === "production" ? "production" : undefined,
      files,
      meta: { atlasSelfDeploy: "1", ref },
    }
  );
  return { id: dep.id, url: `https://${dep.url}`, target, files: files.length };
}
