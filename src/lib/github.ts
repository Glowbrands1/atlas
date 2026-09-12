/**
 * GitHub bridge — lets ATLAS read and write her own source repository.
 *
 * Runs server-side on Vercel (unrestricted egress) using a fine-grained PAT
 * scoped to the single repo, stored in GITHUB_TOKEN. This is the foundation
 * of ATLAS's self-edit capability and also serves as a git proxy for cloud
 * work sessions whose containers cannot reach the GitHub API directly.
 */

const API = "https://api.github.com";
const REPO = process.env.GITHUB_REPO ?? "your-github/atlas";

export interface CommitFile {
  path: string;
  /** utf-8 text, or base64 when encoding === "base64" */
  content: string;
  encoding?: "utf-8" | "base64";
}

export interface CommitRequest {
  branch: string;
  /** branch to fork from when `branch` doesn't exist yet (default: main) */
  baseBranch?: string;
  message: string;
  files?: CommitFile[];
  /** repo paths to delete */
  deletions?: string[];
}

async function gh<T = unknown>(
  path: string,
  init?: RequestInit & { allow404?: boolean }
): Promise<T | null> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is not configured");
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  if (res.status === 404 && init?.allow404) return null;
  if (res.status === 409 && init?.allow404) return null; // empty repo
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GitHub ${res.status} on ${path}: ${body.slice(0, 300)}`);
  }
  if (res.status === 204) return null;
  return (await res.json()) as T;
}

interface RefObj {
  object: { sha: string };
}
interface CommitObj {
  sha: string;
  tree: { sha: string };
}

export async function repoStatus() {
  const repo = await gh<{ default_branch: string; private: boolean }>(
    `/repos/${REPO}`
  );
  const branches =
    (await gh<{ name: string; commit: { sha: string } }[]>(
      `/repos/${REPO}/branches`,
      { allow404: true }
    )) ?? [];
  return {
    repo: REPO,
    private: repo?.private,
    defaultBranch: repo?.default_branch,
    empty: branches.length === 0,
    branches: branches.map((b) => ({ name: b.name, sha: b.commit.sha })),
  };
}

export async function listFiles(ref = "main") {
  const branch = await gh<{ commit: { sha: string } }>(
    `/repos/${REPO}/branches/${encodeURIComponent(ref)}`,
    { allow404: true }
  );
  if (!branch) return { ref, files: [], empty: true };
  const tree = await gh<{
    tree: { path: string; type: string; size?: number; sha: string }[];
    truncated: boolean;
  }>(`/repos/${REPO}/git/trees/${branch.commit.sha}?recursive=1`);
  return {
    ref,
    empty: false,
    truncated: tree?.truncated ?? false,
    files: (tree?.tree ?? [])
      .filter((t) => t.type === "blob")
      .map((t) => ({ path: t.path, size: t.size, sha: t.sha })),
  };
}

export async function readFile(path: string, ref = "main") {
  const data = await gh<{ content: string; encoding: string; sha: string }>(
    `/repos/${REPO}/contents/${path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}?ref=${encodeURIComponent(ref)}`,
    { allow404: true }
  );
  if (!data) return null;
  return {
    path,
    sha: data.sha,
    content:
      data.encoding === "base64"
        ? Buffer.from(data.content, "base64").toString("utf-8")
        : data.content,
  };
}

/** Create a commit on `branch` (creating the branch — or the repo's first
 *  commit — when needed). Returns the new commit sha. */
export async function commitFiles(req: CommitRequest) {
  const { branch, baseBranch = "main", message } = req;
  const files = req.files ?? [];
  const deletions = req.deletions ?? [];
  if (!files.length && !deletions.length)
    throw new Error("commit needs files or deletions");

  // Resolve the parent: target branch → base branch → empty repo
  const parent =
    (await gh<RefObj>(`/repos/${REPO}/git/ref/heads/${encodeURIComponent(branch)}`, {
      allow404: true,
    })) ??
    (await gh<RefObj>(`/repos/${REPO}/git/ref/heads/${encodeURIComponent(baseBranch)}`, {
      allow404: true,
    }));

  const isNewBranch =
    parent !== null &&
    !(await gh<RefObj>(`/repos/${REPO}/git/ref/heads/${encodeURIComponent(branch)}`, {
      allow404: true,
    }));

  let baseTreeSha: string | undefined;
  let parentShas: string[] = [];
  if (parent) {
    const parentCommit = await gh<CommitObj>(
      `/repos/${REPO}/git/commits/${parent.object.sha}`
    );
    baseTreeSha = parentCommit!.tree.sha;
    parentShas = [parent.object.sha];
  }

  // Blobs
  const treeItems: {
    path: string;
    mode: "100644";
    type: "blob";
    sha: string | null;
  }[] = [];
  for (const f of files) {
    const blob = await gh<{ sha: string }>(`/repos/${REPO}/git/blobs`, {
      method: "POST",
      body: JSON.stringify({
        content: f.content,
        encoding: f.encoding === "base64" ? "base64" : "utf-8",
      }),
    });
    treeItems.push({ path: f.path, mode: "100644", type: "blob", sha: blob!.sha });
  }
  for (const d of deletions) {
    treeItems.push({ path: d, mode: "100644", type: "blob", sha: null });
  }

  const tree = await gh<{ sha: string }>(`/repos/${REPO}/git/trees`, {
    method: "POST",
    body: JSON.stringify({
      ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
      tree: treeItems,
    }),
  });

  const commit = await gh<{ sha: string }>(`/repos/${REPO}/git/commits`, {
    method: "POST",
    body: JSON.stringify({ message, tree: tree!.sha, parents: parentShas }),
  });

  // Point the branch at it
  if (!parent || isNewBranch) {
    await gh(`/repos/${REPO}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit!.sha }),
    });
  } else {
    await gh(`/repos/${REPO}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: "PATCH",
      body: JSON.stringify({ sha: commit!.sha, force: false }),
    });
  }

  return {
    branch,
    sha: commit!.sha,
    files: files.length,
    deletions: deletions.length,
    firstCommit: !parent,
  };
}

/** Full tree at `ref` as base64 deploy files (for Vercel source deployments). */
export async function treeAsDeployFiles(ref = "main") {
  const listing = await listFiles(ref);
  if (listing.empty) throw new Error(`ref ${ref} not found or empty`);
  const files = await Promise.all(
    listing.files.map(async (f) => {
      const blob = await gh<{ content: string }>(
        `/repos/${REPO}/git/blobs/${f.sha}`
      );
      return {
        file: f.path,
        data: (blob!.content ?? "").replace(/\n/g, ""),
        encoding: "base64" as const,
      };
    })
  );
  return files;
}

/** Merge `head` into `base` (e.g. preview → main). */
export async function mergeBranch(base: string, head: string, message?: string) {
  const res = await gh<{ sha?: string }>(`/repos/${REPO}/merges`, {
    method: "POST",
    body: JSON.stringify({
      base,
      head,
      commit_message: message ?? `ATLAS: merge ${head} into ${base}`,
    }),
  });
  return { base, head, sha: res?.sha ?? null, merged: !!res };
}

/** Delete a branch (cleanup after merge). Best-effort: GitHub answers 422
 *  (not 404) for a missing ref, so all failures are swallowed. */
export async function deleteBranch(branch: string) {
  try {
    await gh(`/repos/${REPO}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: "DELETE",
      allow404: true,
    });
  } catch {
    // ref didn't exist — nothing to delete
  }
  return { deleted: branch };
}
