import SettingsChrome from "./settings-chrome";

/**
 * The settings workspace shell.
 *
 * A layout rather than a component each page renders: Next keeps it mounted
 * across a navigation between its children, so moving between rooms
 * re-renders the room and nothing else. That is the whole reason the seven
 * `useState` tabs became routes.
 */
export const metadata = {
  title: "Settings · A.T.L.A.S.",
};

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <SettingsChrome>{children}</SettingsChrome>;
}
