import { NextRequest, NextResponse } from "next/server";
import { paidRateLimit } from "@/lib/paidguard";

export const maxDuration = 60;

/**
 * POST /api/tts — ATLAS speaks. Body: { text }.
 * OpenAI gpt-4o-mini-tts shaped by instructions toward ATLAS's voice:
 * a warm, quick-witted rural-Irish woman — kind, wry, melodic. (A voice in
 * that spirit, not an imitation of any real person.) Returns audio/mpeg.
 * 503 when no OPENAI_API_KEY is configured; the client falls back to
 * text-only silently.
 */
const VOICE = process.env.TTS_VOICE ?? "nova";
const MODEL = process.env.TTS_MODEL ?? "gpt-4o-mini-tts";
const SPEED = Number(process.env.TTS_SPEED ?? "") || 0;
const INSTRUCTIONS =
  process.env.TTS_INSTRUCTIONS ??
  "Affect: a warm Irish woman in her thirties from rural Tipperary - kind, quick-witted, bright and upbeat, gently wry, and clearly fond of the person she's talking to. Pitch: noticeably higher than neutral - light, sunny, and feminine, with the soft musical rise and fall of a west-of-Ireland accent, understated and true, never stage-Irish. Delivery: close and personable, like a dear friend across the kitchen table - and quick on her feet: a brisk, energetic pace, distinctly faster than relaxed conversation, lively runs on asides, yet never rushed into swallowing words; gentle emphasis still lands the important things softly. Texture: natural and human - a small breath, a soft mm, a quiet warm chuckle where it truly fits, the tiniest thinking pauses, words occasionally running together the way real speech does. Always contractions. Never flat, never robotic, never theatrical.";

export async function POST(req: NextRequest) {
  const limited = paidRateLimit(req.headers);
  if (limited) return limited;
  const key = process.env.OPENAI_API_KEY;
  if (!key)
    return NextResponse.json({ error: "voice not configured" }, { status: 503 });
  const body = await req.json().catch(() => null);
  const text =
    typeof body?.text === "string" ? body.text.trim().slice(0, 4000) : "";
  if (!text) return NextResponse.json({ error: "no text" }, { status: 400 });
  try {
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        voice: VOICE,
        input: text,
        instructions: INSTRUCTIONS,
        response_format: "mp3",
        ...(SPEED ? { speed: SPEED } : {}),
      }),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200);
      return NextResponse.json(
        { error: `tts failed: ${res.status} ${detail}` },
        { status: 502 }
      );
    }
    const audio = await res.arrayBuffer();
    return new NextResponse(audio, {
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "tts crashed" },
      { status: 502 }
    );
  }
}
