"use client";

import React from "react";
import { useToast } from "@/components/ui/Toast";
import { Input } from "@/components/ui/Input";
import { SettingsSection, Field, Toggle } from "./SettingsSection";
import { clampInt, type LocationSettings } from "./useLocationSettings";

export function BayKioskSettings({
  data,
  saving,
  save,
}: {
  data: LocationSettings;
  saving: boolean;
  save: (patch: Partial<LocationSettings>) => Promise<LocationSettings>;
}) {
  const { toast } = useToast();
  const [editing, setEditing] = React.useState(false);
  const fromData = React.useCallback(
    () => ({
      bayAppEnabled: Boolean(data.bayAppEnabled),
      bayAppUnlockMinutes: clampInt(data.bayAppUnlockMinutes, 1, 60, 10),
      bayAppWarningMinutes: clampInt(data.bayAppWarningMinutes, 1, 60, 10),
      bayAppAutoCancelOnTimeout: data.bayAppAutoCancelOnTimeout === true,
      bayAppGuestEnforcement: data.bayAppGuestEnforcement === true,
      bayAppWalkInBooking: data.bayAppWalkInBooking === true,
    }),
    [data]
  );
  const [draft, setDraft] = React.useState(fromData);

  React.useEffect(() => {
    if (!editing) setDraft(fromData());
  }, [fromData, editing]);

  async function onSave() {
    try {
      await save({
        bayAppEnabled: draft.bayAppEnabled,
        bayAppUnlockMinutes: Number(draft.bayAppUnlockMinutes),
        bayAppWarningMinutes: Number(draft.bayAppWarningMinutes),
        bayAppAutoCancelOnTimeout: draft.bayAppAutoCancelOnTimeout,
        bayAppGuestEnforcement: draft.bayAppGuestEnforcement,
        bayAppWalkInBooking: draft.bayAppWalkInBooking,
      });
      setEditing(false);
      toast({ tone: "success", title: "Kiosk settings saved" });
    } catch (e: unknown) {
      toast({ tone: "error", title: "Couldn't save kiosk settings", description: e instanceof Error ? e.message : undefined });
    }
  }

  return (
    <SettingsSection
      title="Kiosk behavior"
      description="Controls the Tee24 Bay Kiosk app running on each bay computer. These switches apply to bays whose kiosk is on version 1.5.1 or later; a bay on an older version works as if they were all off. Each bay's version is listed under Bay computers below."
      editing={editing}
      onEdit={() => setEditing(true)}
      onCancel={() => {
        setEditing(false);
        setDraft(fromData());
      }}
      onSave={onSave}
      saving={saving}
    >
      {!editing ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Kiosk enabled" value={data.bayAppEnabled ? "Yes" : "No"} />
          <Field label="Unlock window" value={`${clampInt(data.bayAppUnlockMinutes, 1, 60, 10)} minutes`} />
          <Field label="Upcoming reservation notice" value={`${clampInt(data.bayAppWarningMinutes, 1, 60, 10)} minutes before`} />
          <Field label="Auto-cancel if not unlocked" value={data.bayAppAutoCancelOnTimeout === true ? "Yes" : "No (prompt just closes)"} />
          <Field label="Unauthorized-guest enforcement" value={data.bayAppGuestEnforcement === true ? "On (player count checked, guests charged)" : "Off"} />
          <Field label="Sign in at Play" value={data.bayAppWalkInBooking === true ? "On (Play asks for the member's phone number)" : "Off (Play just starts GSPro)"} />
        </div>
      ) : (
        <div className="space-y-5">
          <Toggle
            checked={draft.bayAppEnabled}
            onChange={(v) => setDraft((d) => ({ ...d, bayAppEnabled: v }))}
            label="Enable bay kiosk"
            hint="Reservation locks. The player on the bay is warned before a reservation, and when it starts the kiosk locks until the member (or an admin) enters their phone number. A round already on screen stays open behind the lock."
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Unlock window (minutes)"
              type="number"
              inputMode="numeric"
              min={1}
              max={60}
              value={draft.bayAppUnlockMinutes}
              onChange={(e) => setDraft((d) => ({ ...d, bayAppUnlockMinutes: Number(e.target.value) }))}
              hint="How long the lock waits for the member to sign in. The kiosk counts it down on screen."
            />
            <Input
              label="Upcoming notice (minutes before)"
              type="number"
              inputMode="numeric"
              min={1}
              max={60}
              value={draft.bayAppWarningMinutes}
              onChange={(e) => setDraft((d) => ({ ...d, bayAppWarningMinutes: Number(e.target.value) }))}
              hint="When to warn the current player that a reservation is coming up."
            />
          </div>
          <Toggle
            checked={draft.bayAppAutoCancelOnTimeout}
            onChange={(v) => setDraft((d) => ({ ...d, bayAppAutoCancelOnTimeout: v }))}
            label="Auto-cancel reservation on timeout"
            hint="Off by default. When on, a reservation nobody signs in to within the unlock window is cancelled and the bay opens for play. When off, the lock simply closes after the window and the reservation is kept."
          />
          <Toggle
            checked={draft.bayAppGuestEnforcement}
            onChange={(v) => setDraft((d) => ({ ...d, bayAppGuestEnforcement: v }))}
            label="Enforce player count (unauthorized-guest charge)"
            hint="Off by default. When on, the kiosk reads the player count from GSPro and compares it with the members and guests on the bay. With too many players it asks for another member's phone number, a $25 guest, or “Additional players are authorized”, which raises an alert in Bay Alerts for review. Admins and members on a plan with no guest limit are never asked."
          />
          <Toggle
            checked={draft.bayAppWalkInBooking}
            onChange={(v) => setDraft((d) => ({ ...d, bayAppWalkInBooking: v }))}
            label="Sign in at Play"
            hint="Off by default. When on, pressing Play asks for the member's phone number while GSPro loads. Only active members, pass holders and admins get in, and a member can be signed in on one bay at a time. On a free bay the member picks how long they want (up to 3 hours, or until the next reservation) and the bay is reserved for them from now; Sign Out or the inactivity close ends it."
          />
        </div>
      )}
    </SettingsSection>
  );
}
