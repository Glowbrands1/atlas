"use client";

import { IconRefresh } from "@/components/icons";
import { EL_CREDITS_PER_MINUTE_RANGE, elMinutes } from "@/lib/voicecost";
import { Card, Meter, Row, Rows } from "../parts";
import type { Quota } from "../types";

/** Below this share of the monthly allowance the remaining-minutes row warns. */
const LOW = 0.15;

/**
 * The ElevenLabs balance.
 *
 * THE CEILING HERE IS MINUTES, NOT DOLLARS, and the minutes are an estimate
 * — their own records put a call between 440 and 670 credits a minute
 * depending on how much of it she spends speaking. The estimate is labelled
 * as one, in the copy, rather than being rendered as a settled figure.
 *
 * `configured: false` and a zero balance are rendered as different states on
 * purpose. "The server has no ElevenLabs key" and "the account is out of
 * credits" lead to completely different actions, and a page that shows both
 * as an empty meter has told the Owner nothing.
 */
export default function AccountCard({
  quota,
  onRefresh,
}: {
  quota: Quota | null;
  onRefresh: () => void;
}) {
  const remaining = quota?.remaining ?? 0;
  const limit = Math.max(1, quota?.limit ?? 1);
  const share = remaining / limit;
  const low = share < LOW;

  return (
    <Card
      title="The ElevenLabs account"
      labelledBy="set-elaccount-h"
      action={
        <button type="button" className="set-btn set-btn--quiet" onClick={onRefresh}>
          <IconRefresh /> Refresh
        </button>
      }
    >
      {quota?.configured ? (
        <>
          <Rows>
            <Row label="Plan" value={quota.tier ?? "unknown"} />
            <Row
              label="Credits"
              value={
                (quota.remaining ?? 0).toLocaleString() +
                " of " +
                (quota.limit ?? 0).toLocaleString() +
                " left"
              }
            />
            <Row
              label="Agent minutes (estimated)"
              value={
                "about " + elMinutes(remaining) + " of " + elMinutes(quota.limit ?? 0) + " left"
              }
              tone={low ? "warn" : undefined}
            />
            <Row
              label="Resets"
              value={quota.resetsAt ? new Date(quota.resetsAt).toLocaleDateString() : "—"}
            />
            <Row
              label="Usable right now"
              value={quota.ok ? "yes" : "no — " + (quota.error ?? "out of credits")}
              tone={quota.ok ? "ok" : "warn"}
            />
          </Rows>
          <Meter
            fraction={share}
            tone={low ? "warn" : undefined}
            label={`${Math.round(share * 100)}% of the monthly ElevenLabs allowance remains`}
          />
          <p className="set-fine">
            The ceiling here is minutes, not dollars. Minutes are an estimate: their own records put
            a call between {EL_CREDITS_PER_MINUTE_RANGE[0]} and {EL_CREDITS_PER_MINUTE_RANGE[1]}{" "}
            credits a minute depending on how much of it she spends speaking, so this uses the
            middle of that range. The earlier estimate assumed 1,000 a minute and was
            pessimistic by about half.
          </p>
        </>
      ) : (
        <p className="set-empty">
          {quota === null
            ? "Reading the account…"
            : "ElevenLabs is not configured on the server — there is no key to read a balance with."}
        </p>
      )}
    </Card>
  );
}
