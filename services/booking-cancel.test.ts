import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------- A stand-in for the one booking the service reads and cancels ----------

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-14T16:57:00Z");
let booking: Row | null = null;
/** The location's saved cancellation text, or null when it never saved one. */
let saved: { enabled: boolean; template: string } | null = null;

const db = {
  booking: {
    findUnique: vi.fn(async () =>
      booking
        ? { ...booking, Location: { name: "Tee24 Louisville", slug: "louisville", organizationId: "org1", notifications: saved ? [saved] : [] } }
        : null,
    ),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      if (!booking || booking.id !== where.id || booking.canceledAt != null) return { count: 0 };
      Object.assign(booking, data);
      return { count: 1 };
    }),
  },
};

const deliverMemberMessage = vi.fn<(input: Row) => Promise<{ ok: boolean; channel: string }>>(async () => ({ ok: true, channel: "SMS" }));
const audit = vi.fn<(entry: Row) => Promise<void>>(async () => {});

vi.mock("@/lib/db", () => ({ getPrisma: () => db }));
vi.mock("@/lib/notify", () => ({ deliverMemberMessage: (input: Row) => deliverMemberMessage(input) }));
vi.mock("@/lib/audit", () => ({ audit: (entry: Row) => audit(entry) }));
vi.mock("@/lib/sendEmail", () => ({ sendEmail: vi.fn() }));
vi.mock("./availability.service", () => ({ getAvailableBaysAtExactWindow: vi.fn(), isSpecificBayAvailableAtExactWindow: vi.fn() }));

import { cancelBooking } from "./booking.service";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  deliverMemberMessage.mockClear();
  audit.mockClear();
  saved = null;
  // 10:00 AM – 1:00 PM Eastern on Dec 14: started, an hour left.
  booking = {
    id: "bk1", locationId: "loc1", bayNumber: 10,
    start: new Date("2026-12-14T15:00:00Z"), end: new Date("2026-12-14T18:00:00Z"),
    firstName: "Pat", lastName: "Lee", email: "pat@example.com", phone: "(502) 555-1234",
    managementToken: "tok", memberId: "m1", canceledAt: null,
  };
});

describe("cancelBooking", () => {
  it("records that the holder cancelled from their link, and texts them the date and time", async () => {
    await cancelBooking("bk1", { via: "MANAGE_LINK" });

    expect(booking).toMatchObject({ canceledAt: NOW, canceledVia: "MANAGE_LINK", canceledByAdminId: null });
    expect(deliverMemberMessage).toHaveBeenCalledTimes(1);
    expect(deliverMemberMessage.mock.calls[0][0]).toMatchObject({
      phone: "+15025551234",
      memberId: "m1",
      text: "Your Tee24 Golf reservation has been cancelled for Dec 14, 2026 at 10:00 AM.",
      category: "TRANSACTIONAL",
      ledger: { locationId: "loc1", source: "booking.cancelled" },
    });
    expect(audit.mock.calls[0][0]).toMatchObject({ action: "booking.cancel", entityType: "Booking", entityId: "bk1", actorRole: "GUEST", actorId: null, metadata: { via: "MANAGE_LINK", bayNumber: 10 } });
  });

  it("records which staff member cancelled it", async () => {
    await cancelBooking("bk1", { via: "ADMIN", adminId: "admin-colin" });

    expect(booking).toMatchObject({ canceledVia: "ADMIN", canceledByAdminId: "admin-colin" });
    expect(audit.mock.calls[0][0]).toMatchObject({ actorRole: "ADMIN", actorId: "admin-colin" });
    // The holder is told when staff cancel for them.
    expect(deliverMemberMessage).toHaveBeenCalledTimes(1);
  });

  it("records a cancellation made in the app against the member", async () => {
    await cancelBooking("bk1", { via: "MEMBER_APP", memberId: "m1" });

    expect(booking).toMatchObject({ canceledVia: "MEMBER_APP", canceledByAdminId: null });
    expect(audit.mock.calls[0][0]).toMatchObject({ actorRole: "MEMBER", actorId: "m1" });
  });

  it("uses the wording the location saved", async () => {
    saved = { enabled: true, template: "Hi {{firstName}}, Bay {{bayNumber}} on {{date}} at {{startTime}} is cancelled." };
    await cancelBooking("bk1", { via: "MANAGE_LINK" });
    expect(deliverMemberMessage.mock.calls[0][0]).toMatchObject({ text: "Hi Pat, Bay 10 on Dec 14, 2026 at 10:00 AM is cancelled." });
  });

  it("sends nothing when the location switched the text off, but still records it", async () => {
    saved = { enabled: false, template: "Cancelled." };
    await cancelBooking("bk1", { via: "MANAGE_LINK" });
    expect(deliverMemberMessage).not.toHaveBeenCalled();
    expect(booking).toMatchObject({ canceledVia: "MANAGE_LINK" });
  });

  it("sends nothing for a reservation that had already ended", async () => {
    booking!.end = new Date("2026-12-14T16:00:00Z");
    await cancelBooking("bk1", { via: "ADMIN", adminId: "admin-colin" });
    expect(deliverMemberMessage).not.toHaveBeenCalled();
    expect(booking).toMatchObject({ canceledVia: "ADMIN" });
  });

  it("a second cancel is refused and sends no second text", async () => {
    await cancelBooking("bk1", { via: "MANAGE_LINK" });
    await expect(cancelBooking("bk1", { via: "ADMIN", adminId: "admin-colin" })).rejects.toThrow("Booking already canceled");
    expect(deliverMemberMessage).toHaveBeenCalledTimes(1);
    expect(booking).toMatchObject({ canceledVia: "MANAGE_LINK", canceledByAdminId: null });
  });

  it("two cancels landing together: only the one that cancels it records and texts", async () => {
    // Both read the booking as live; the database lets one update through.
    const stale = { ...booking! };
    db.booking.findUnique.mockImplementationOnce(async () => ({ ...stale, Location: { name: "Tee24 Louisville", slug: "louisville", organizationId: "org1", notifications: [] } }));
    await cancelBooking("bk1", { via: "MANAGE_LINK" });
    db.booking.findUnique.mockImplementationOnce(async () => ({ ...stale, Location: { name: "Tee24 Louisville", slug: "louisville", organizationId: "org1", notifications: [] } }));
    await expect(cancelBooking("bk1", { via: "MANAGE_LINK" })).rejects.toThrow("Booking already canceled");
    expect(deliverMemberMessage).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("a text that fails does not undo the cancellation", async () => {
    deliverMemberMessage.mockRejectedValueOnce(new Error("carrier down"));
    await expect(cancelBooking("bk1", { via: "MANAGE_LINK" })).resolves.toMatchObject({ id: "bk1", canceledAt: NOW });
    expect(booking).toMatchObject({ canceledAt: NOW });
  });

  it("refuses a reservation that does not exist", async () => {
    booking = null;
    await expect(cancelBooking("nope", { via: "MANAGE_LINK" })).rejects.toThrow("Booking not found");
  });
});
