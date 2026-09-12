"use client";

import ThemeControls from "@/components/theme-controls";
import { Card, Row, RoomHead, Rows } from "../parts";

/**
 * Appearance.
 *
 * A NEW ROOM, and the one place this reorganisation adds rather than moves.
 * The theme and contrast dials existed — they live in the shell's sidebar
 * foot and in the drawer — but Settings, the page whose subtitle is "every
 * dial, in one place", did not carry them. That was a gap in the promise
 * rather than a missing feature, and this room closes it without a second
 * implementation: it mounts the SAME components/theme-controls.tsx the shell
 * mounts, so both read and write one store and cannot disagree.
 *
 * Both dials are three-state and the middle state is "system". Contrast's
 * "normal" is NOT the same as system: tokens.css lets an explicit "normal"
 * overrule the OS's prefers-contrast, which is a real thing to want and a
 * real thing to be unable to say if the control only offers on and off.
 */
export default function AppearanceView() {
  return (
    <>
      <RoomHead
        title="Appearance"
        blurb="Theme and contrast. Stored in this browser, applied before the first frame."
      />

      <Card title="Theme and contrast" labelledBy="set-theme-h">
        <p className="set-note">
          The two dials. Dark is the designed default; light is an explicit choice. Both take effect
          immediately and are remembered on this device.
        </p>
        <div className="set-actions">
          <ThemeControls />
        </div>
      </Card>

      <Card title="How it works" labelledBy="set-theme-how-h">
        <Rows>
          <Row label="Where the choice lives" value="this browser's local storage" />
          <Row label="When it is applied" value="in the document head, before the first paint" />
          <Row label="Middle setting" value="the ATLAS default: dark" />
          <Row
            label="High contrast"
            value="one number, which walks every ink and line away from its ground"
          />
        </Rows>
        <p className="set-fine">
          Applied pre-paint on purpose. Stamping the theme after React mounts means a cold load
          paints the wrong one and then swaps — and because contrast drives every ink step, that
          swap is a page of unreadable text, briefly.
        </p>
      </Card>
    </>
  );
}
