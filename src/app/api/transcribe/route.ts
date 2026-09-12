import { NextRequest, NextResponse } from "next/server";
import { paidRateLimit } from "@/lib/paidguard";

export const maxDuration = 60;

/**
 * POST /api/transcribe — voice message → text.
 * Body: { audio: base64, mime: "audio/webm" | "audio/mp4" | ... }
 * Uses Gemini (audio-capable, generous free tier). Falls back to OpenAI
 * Whisper if only that key exists.
 */
export async function POST(req: NextRequest) {
  try {
    const limited = paidRateLimit(req.headers);
    if (limited) return limited;

    const body = await req.json().catch(() => null);
    const audio = typeof body?.audio === "string" ? body.audio : "";
    const mime = typeof body?.mime === "string" ? body.mime : "audio/webm";
    if (!audio)
      return NextResponse.json({ error: "no audio" }, { status: 400 });
    if (audio.length > 14_000_000)
      return NextResponse.json({ error: "recording too long" }, { status: 413 });

    if (process.env.OPENAI_API_KEY) {
      // gpt-4o-mini-transcribe: whisper-class accuracy at much lower latency.
      // On any failure fall through to Gemini below.
      try {
        const form = new FormData();
        const bytes = Buffer.from(audio, "base64");
        const ext = mime.includes("mp4")
          ? "audio.mp4"
          : mime.includes("mpeg") || mime.includes("mp3")
            ? "audio.mp3"
            : mime.includes("wav")
              ? "audio.wav"
              : mime.includes("ogg")
                ? "audio.ogg"
                : "audio.webm";
        form.append(
          "file",
          new Blob([new Uint8Array(bytes)], { type: mime }),
          ext
        );
        form.append("model", process.env.STT_MODEL ?? "gpt-4o-mini-transcribe");
        const res = await fetch(
          "https://api.openai.com/v1/audio/transcriptions",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            },
            body: form,
          }
        );
        if (!res.ok)
          throw new Error(`stt ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const data = await res.json();
        const text = String(data.text ?? "").trim();
        if (text) return NextResponse.json({ text });
      } catch (err) {
        console.error("openai stt failed, falling back to gemini", err);
      }
    }

    if (process.env.GEMINI_API_KEY) {
      const model = process.env.GEMINI_TRANSCRIBE_MODEL ?? "gemini-flash-latest";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": process.env.GEMINI_API_KEY,
          },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text: "Transcribe this voice message verbatim. Output ONLY the transcribed words — no commentary, no timestamps, no quotes. Clean up filler sounds (um, uh) but keep every real word.",
                  },
                  { inlineData: { mimeType: mime, data: audio } },
                ],
              },
            ],
            generationConfig: { maxOutputTokens: 2048 },
          }),
        }
      );
      if (!res.ok)
        throw new Error(`gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      const text: string = (data.candidates?.[0]?.content?.parts ?? [])
        .map((p: { text?: string }) => p.text ?? "")
        .join("")
        .trim();
      return NextResponse.json({ text });
    }

    if (process.env.OPENAI_API_KEY) {
      const form = new FormData();
      const bytes = Buffer.from(audio, "base64");
      form.append(
        "file",
        new Blob([new Uint8Array(bytes)], { type: mime }),
        mime.includes("mp4") ? "audio.mp4" : "audio.webm"
      );
      form.append("model", "whisper-1");
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: form,
      });
      if (!res.ok)
        throw new Error(`whisper ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      return NextResponse.json({ text: String(data.text ?? "").trim() });
    }

    return NextResponse.json(
      { error: "no transcription provider configured (GEMINI_API_KEY)" },
      { status: 500 }
    );
  } catch (err) {
    console.error("transcribe failed", err);
    const detail = err instanceof Error ? err.message.slice(0, 200) : "unknown";
    return NextResponse.json(
      { error: "transcription failed", detail },
      { status: 500 }
    );
  }
}
