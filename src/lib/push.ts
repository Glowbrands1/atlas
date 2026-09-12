import crypto from "crypto";
import { db } from "@/db";
import { sql } from "drizzle-orm";

/**
 * Web Push with zero dependencies: RFC 8291 (aes128gcm content encryption)
 * + RFC 8292 (VAPID) on Node crypto. The encryption path is verified against
 * the RFC 8291 Appendix A test vector. Everything here is a quiet no-op
 * (route returns 503) until VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY exist in
 * the environment — base64url raw P-256: 65-byte uncompressed point and
 * 32-byte scalar, the standard web-push keypair format.
 */

const b64u = (buf: Buffer | Uint8Array) =>
  Buffer.from(buf).toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

export function pushConfigured(): boolean {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

// ── schema bootstrap (memoized; retries on next call after a failure) ──
let schemaReady: Promise<boolean> | null = null;
export function ensurePushSchema(): Promise<boolean> {
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await db.execute(sql`CREATE TABLE IF NOT EXISTS push_subscriptions (
          id serial PRIMARY KEY,
          endpoint text UNIQUE NOT NULL,
          p256dh text NOT NULL,
          auth text NOT NULL,
          user_agent text,
          created_at timestamptz NOT NULL DEFAULT now()
        )`);
        return true;
      } catch (err) {
        console.error("push: schema bootstrap failed", err);
        schemaReady = null;
        return false;
      }
    })();
  }
  return schemaReady;
}

export async function saveSubscription(
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  userAgent?: string
) {
  await db.execute(sql`INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent)
    VALUES (${sub.endpoint}, ${sub.keys.p256dh}, ${sub.keys.auth}, ${userAgent ?? null})
    ON CONFLICT (endpoint) DO UPDATE SET p256dh = ${sub.keys.p256dh}, auth = ${sub.keys.auth}`);
}

export async function removeSubscription(endpoint: string) {
  await db.execute(sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`);
}

export async function subscriptionCount(): Promise<number> {
  const rows = (await db.execute(
    sql`SELECT count(*)::int AS n FROM push_subscriptions`
  )) as unknown as { n: number }[];
  return rows[0]?.n ?? 0;
}

function encrypt(plaintext: string, uaPublic: Buffer, authSecret: Buffer): Buffer {
  const salt = crypto.randomBytes(16);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const asPub = Buffer.concat([
    Buffer.from([4]),
    fromB64u(jwk.x as string),
    fromB64u(jwk.y as string),
  ]);
  const uaKey = crypto.createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: b64u(uaPublic.subarray(1, 33)),
      y: b64u(uaPublic.subarray(33, 65)),
    },
    format: "jwk",
  });
  const shared = crypto.diffieHellman({ privateKey, publicKey: uaKey });
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    uaPublic,
    asPub,
  ]);
  const ikm = Buffer.from(
    crypto.hkdfSync("sha256", shared, authSecret, keyInfo, 32)
  );
  const cek = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      ikm,
      salt,
      Buffer.from("Content-Encoding: aes128gcm\0"),
      16
    )
  );
  const nonce = Buffer.from(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12)
  );
  const header = Buffer.concat([
    salt,
    Buffer.from([0, 0, 16, 0]), // rs = 4096
    Buffer.from([asPub.length]),
    asPub,
  ]);
  const padded = Buffer.concat([Buffer.from(plaintext), Buffer.from([2])]);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  return Buffer.concat([
    header,
    cipher.update(padded),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function vapidAuth(endpoint: string): string {
  const publicB64u = process.env.VAPID_PUBLIC_KEY as string;
  const privateB64u = process.env.VAPID_PRIVATE_KEY as string;
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(
    Buffer.from(
      JSON.stringify({
        aud,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: process.env.VAPID_SUBJECT ?? "mailto:owner.personal@example.com",
      })
    )
  );
  const pub = fromB64u(publicB64u);
  const key = crypto.createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: privateB64u,
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
    },
    format: "jwk",
  });
  const sig = crypto.sign("sha256", Buffer.from(`${header}.${claims}`), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${publicB64u}`;
}

async function sendTo(
  sub: { endpoint: string; p256dh: string; auth: string },
  payload: string
): Promise<"ok" | "gone" | "error"> {
  try {
    const body = encrypt(payload, fromB64u(sub.p256dh), fromB64u(sub.auth));
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        TTL: "86400",
        Urgency: "normal",
        "Content-Encoding": "aes128gcm",
        Authorization: vapidAuth(sub.endpoint),
      },
      body: new Uint8Array(body),
    });
    if (res.status === 404 || res.status === 410) return "gone";
    return res.ok ? "ok" : "error";
  } catch {
    return "error";
  }
}

export async function pushAll(
  title: string,
  body: string,
  url = "/"
): Promise<{ sent: number; failed: number; removed: number }> {
  if (!pushConfigured()) return { sent: 0, failed: 0, removed: 0 };
  if (!(await ensurePushSchema())) return { sent: 0, failed: 0, removed: 0 };
  const subs = (await db.execute(
    sql`SELECT endpoint, p256dh, auth FROM push_subscriptions`
  )) as unknown as { endpoint: string; p256dh: string; auth: string }[];
  const payload = JSON.stringify({ title, body, url });
  let sent = 0;
  let failed = 0;
  let removed = 0;
  for (const s of subs) {
    const r = await sendTo(s, payload);
    if (r === "ok") sent++;
    else if (r === "gone") {
      removed++;
      await removeSubscription(s.endpoint).catch(() => {});
    } else failed++;
  }
  return { sent, failed, removed };
}
