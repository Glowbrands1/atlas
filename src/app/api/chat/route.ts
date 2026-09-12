import { NextRequest, NextResponse } from "next/server";
import { atlasRespond, UnknownConversation } from "@/lib/atlas";
import { paidRateLimit } from "@/lib/paidguard";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const limited = paidRateLimit(req.headers);
    if (limited) return limited;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const {
      conversationId,
      message,
      provider,
      council,
      temporary,
      voice,
      stream,
      pageContext,
    } = body;
    if (typeof message !== "string" || !message.trim()) {
      return NextResponse.json({ error: "Empty message" }, { status: 400 });
    }
    const run = (onDelta?: (t: string) => void) =>
      atlasRespond(
        typeof conversationId === "number" ? conversationId : null,
        message.trim(),
        typeof provider === "string" ? provider : undefined,
        council === true,
        temporary === true,
        voice === true,
        onDelta,
        typeof pageContext === "string" ? pageContext.slice(0, 400) : ""
      );
    if (stream === true) {
      // SSE: text deltas as the model produces them, then the full result.
      // The voice UI starts speaking at the first sentence boundary.
      const enc = new TextEncoder();
      const rs = new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (obj: unknown) => {
            try {
              controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
            } catch {
              // client went away mid-stream; finish the turn server-side
            }
          };
          try {
            const result = await run((t) => emit({ delta: t }));
            emit({ done: result });
          } catch (err) {
            if (err instanceof UnknownConversation) {
              emit({ error: err.message });
            } else {
              console.error("chat stream error", err);
              emit({ error: "ATLAS hit an internal error" });
            }
          }
          try {
            controller.close();
          } catch {
            // already closed
          }
        },
      });
      return new Response(rs, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
        },
      });
    }
    const result = await run();
    return NextResponse.json(result);
  } catch (err) {
    // a.43: a stale or deleted conversation is the client being out of date,
    // not ATLAS breaking. 404 lets the UI start a fresh thread instead of
    // showing them an error they cannot act on.
    if (err instanceof UnknownConversation) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    console.error("chat error", err);
    return NextResponse.json({ error: "ATLAS hit an internal error" }, { status: 500 });
  }
}
