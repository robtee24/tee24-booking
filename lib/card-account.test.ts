// Which Square account a card is attached to, as shown on the member profile and
// on Billing → Card accounts. Pure logic only (no database, no Square).
import { describe, expect, it } from "vitest";
import { breakDownByAccount, describeCardAccount, type AccountBreakdownCard, type CardAccountRef } from "@/lib/card-account";

const LOU: CardAccountRef = { locationId: "loc_lou", slug: "louisville", name: "Louisville", merchantId: "M_LOU", merchantName: "Tee24 Clarksville" };
const CLK: CardAccountRef = { locationId: "loc_clk", slug: "clarksville", name: "Clarksville", merchantId: "M_CLK", merchantName: "Kentuckiana Indoor Golf" };
const accounts = [CLK, LOU];

describe("describeCardAccount", () => {
  it("names the member's own location's account, with the name it has in Square", () => {
    expect(describeCardAccount({ squareCardId: "ccof:1", squareMerchantId: "M_LOU" }, "loc_lou", accounts)).toEqual({
      kind: "HOME", label: "Louisville Square account", locationId: "loc_lou", locationName: "Louisville", merchantId: "M_LOU", squareName: "Tee24 Clarksville",
    });
  });

  it("flags a card that is in another location's account", () => {
    expect(describeCardAccount({ squareCardId: "ccof:1", squareMerchantId: "M_CLK" }, "loc_lou", accounts)).toMatchObject({ kind: "OTHER", locationId: "loc_clk", locationName: "Clarksville", label: "Clarksville Square account" });
  });

  it("says a record-only card is not linked", () => {
    expect(describeCardAccount({ squareCardId: null, squareMerchantId: null }, "loc_lou", accounts)).toMatchObject({ kind: "NOT_LINKED", merchantId: null });
  });

  it("says so when the account was never recorded", () => {
    expect(describeCardAccount({ squareCardId: "ccof:1", squareMerchantId: null }, "loc_lou", accounts).kind).toBe("UNKNOWN");
  });

  it("flags a card in an account that is no longer connected", () => {
    expect(describeCardAccount({ squareCardId: "ccof:1", squareMerchantId: "M_GONE" }, "loc_lou", accounts)).toMatchObject({ kind: "DISCONNECTED", merchantId: "M_GONE" });
  });

  it("treats a Square account shared by two locations as each one's own", () => {
    const shared = [{ ...CLK, merchantId: "M_ONE" }, { ...LOU, merchantId: "M_ONE" }];
    expect(describeCardAccount({ squareCardId: "ccof:1", squareMerchantId: "M_ONE" }, "loc_lou", shared)).toMatchObject({ kind: "HOME", locationId: "loc_lou" });
    expect(describeCardAccount({ squareCardId: "ccof:1", squareMerchantId: "M_ONE" }, "loc_clk", shared)).toMatchObject({ kind: "HOME", locationId: "loc_clk" });
  });
});

describe("breakDownByAccount", () => {
  const card = (over: Partial<AccountBreakdownCard>): AccountBreakdownCard => ({ id: "pm", memberId: "m1", memberActive: true, isDefault: true, squareCardId: "ccof:1", squareMerchantId: "M_LOU", ...over });

  it("groups a location's cards by the account that holds them, own account first", () => {
    const rows = breakDownByAccount(
      [
        card({ id: "a", memberId: "m1" }),
        card({ id: "b", memberId: "m1", isDefault: false }),
        card({ id: "c", memberId: "m2", memberActive: false }),
        card({ id: "d", memberId: "m3", squareMerchantId: "M_CLK" }),
        card({ id: "e", memberId: "m4", squareCardId: null, squareMerchantId: null }),
        card({ id: "f", memberId: "m5", squareMerchantId: null, isDefault: false }),
      ],
      "loc_lou",
      accounts,
    );
    expect(rows.map((r) => [r.kind, r.cards, r.members, r.activeDefaultCards])).toEqual([
      ["HOME", 3, 2, 1],
      ["OTHER", 1, 1, 1],
      ["UNKNOWN", 1, 1, 0],
      ["NOT_LINKED", 1, 1, 1],
    ]);
    expect(rows[1]).toMatchObject({ label: "Clarksville Square account", merchantId: "M_CLK", squareName: "Kentuckiana Indoor Golf" });
  });

  it("returns nothing for a location with no cards", () => {
    expect(breakDownByAccount([], "loc_lou", accounts)).toEqual([]);
  });
});
