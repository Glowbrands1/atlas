import AtlasChat from "@/components/chat";

/**
 * The Chat route. The chat itself lives in components/chat.tsx (s07) so the
 * shell can also open it as the "Ask ATLAS" panel beside any other page;
 * this page is the full-width version of the same component.
 */
export default function ChatPage() {
  return <AtlasChat />;
}
