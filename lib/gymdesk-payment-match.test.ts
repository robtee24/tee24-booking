// A payment GymDesk took is found in Square so it can be refunded to the card.
import { describe, expect, it } from "vitest";
import { gymDeskPaymentProblem, pickGymDeskPayment, takenByGymDesk, type SquarePaymentSeen } from "./gymdesk-payment-match";

const pay = (over: Partial<SquarePaymentSeen> = {}): SquarePaymentSeen => ({ id: "sq1", status: "COMPLETED", amountCents: 9500, refundedCents: 0, createdAt: "2026-11-27T11:06:00Z", customerId: "CUST", merchantId: "M1", ...over });
// The import keeps the day only: noon UTC on the day GymDesk took the payment.
const charge = { chargedAt: new Date("2026-11-27T12:00:00Z"), amountCents: 9500, needCents: 9500, customerIds: ["CUST"], linkedPaymentIds: [] as string[] };

describe("which charges GymDesk took", () => {
  it("an imported payment with no Square payment on it", () => {
    expect(takenByGymDesk({ squarePaymentId: null, idempotencyKey: "gymdesk-pay:cl123" })).toBe(true);
  });
  it("not one already matched to Square, and not cash or the app's own", () => {
    expect(takenByGymDesk({ squarePaymentId: "sq1", idempotencyKey: "gymdesk-pay:cl123" })).toBe(false);
    expect(takenByGymDesk({ squarePaymentId: null, idempotencyKey: "manual_inv1_1" })).toBe(false);
    expect(takenByGymDesk({ squarePaymentId: null, idempotencyKey: "inv_1_attempt_1" })).toBe(false);
    expect(takenByGymDesk({ squarePaymentId: null, idempotencyKey: null })).toBe(false);
  });
});

describe("finding the Square payment behind a GymDesk payment", () => {
  it("the member's payment of that amount on that day", () => {
    const r = pickGymDeskPayment({ ...charge, payments: [pay()] });
    expect(r).toEqual({ ok: true, payment: pay() });
  });

  it("never someone else's payment of the same amount on the same day", () => {
    const r = pickGymDeskPayment({ ...charge, payments: [pay({ id: "other", customerId: "SOMEONE_ELSE" })] });
    expect(r).toEqual({ ok: false, reason: "NOT_FOUND" });
  });

  it("not a different amount, a failed payment, or last month's", () => {
    const payments = [pay({ id: "a", amountCents: 4750 }), pay({ id: "b", status: "FAILED" }), pay({ id: "c", createdAt: "2026-10-27T10:05:00Z" })];
    expect(pickGymDeskPayment({ ...charge, payments })).toEqual({ ok: false, reason: "NOT_FOUND" });
  });

  it("a payment taken late in the evening, the next day in UTC, is still the one", () => {
    const late = pay({ createdAt: "2026-11-28T03:30:00Z" });
    expect(pickGymDeskPayment({ ...charge, payments: [late] })).toEqual({ ok: true, payment: late });
  });

  it("a member with no Square customer on record cannot be matched", () => {
    expect(pickGymDeskPayment({ ...charge, customerIds: [], payments: [pay()] })).toEqual({ ok: false, reason: "NO_SQUARE_CUSTOMER" });
  });

  it("a payment Square has already refunded is not refunded again", () => {
    const r = pickGymDeskPayment({ ...charge, payments: [pay({ refundedCents: 9500 })] });
    expect(r).toEqual({ ok: false, reason: "ALREADY_REFUNDED" });
  });

  it("a part refund needs only that much left on the payment", () => {
    const partly = pay({ refundedCents: 5000 });
    expect(pickGymDeskPayment({ ...charge, needCents: 4500, payments: [partly] })).toEqual({ ok: true, payment: partly });
    expect(pickGymDeskPayment({ ...charge, needCents: 4501, payments: [partly] })).toEqual({ ok: false, reason: "ALREADY_REFUNDED" });
  });

  it("two memberships on one card, same amount, same morning: each charge gets its own payment", () => {
    const first = pay({ id: "sqA", createdAt: "2026-11-27T10:05:00Z" });
    const second = pay({ id: "sqB", createdAt: "2026-11-27T10:06:00Z" });
    const one = pickGymDeskPayment({ ...charge, payments: [first, second] });
    expect(one).toEqual({ ok: true, payment: second }); // nearest to the imported time
    const two = pickGymDeskPayment({ ...charge, linkedPaymentIds: ["sqB"], payments: [first, second] });
    expect(two).toEqual({ ok: true, payment: first });
  });

  it("the card's Square customer counts as the member's", () => {
    const r = pickGymDeskPayment({ ...charge, customerIds: ["OLD", "CARD_OWNER"], payments: [pay({ customerId: "CARD_OWNER" })] });
    expect(r.ok).toBe(true);
  });
});

describe("what staff are told when it cannot be found", () => {
  it("says nothing was sent and where to refund instead", () => {
    expect(gymDeskPaymentProblem("NOT_FOUND")).toMatch(/Nothing was sent.*Square dashboard.*account credit/);
    expect(gymDeskPaymentProblem("ALREADY_REFUNDED")).toMatch(/already refunded.*Nothing was sent/);
    expect(gymDeskPaymentProblem("NO_SQUARE_CUSTOMER")).toMatch(/no Square customer/);
  });
});
