import { agentCompletion } from "@/lib/agents-bridge";

// a.15: tool turns (calendar, memory) can run long; keep the stream alive.
export const maxDuration = 300;

export async function POST(req: Request) {
  return agentCompletion(req);
}
