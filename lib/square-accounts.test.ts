// Which Square account a card is charged through, and whether saving a card may
// collect overdue invoices. Pure logic only (no database, no Square).
import { describe, expect, it } from "vitest";
import { routeCardToAccount, SQUARE_CARD_ACCOUNT_GONE, SQUARE_NOT_CONNECTED, type SquareCreds } from "@/lib/square";
import { shouldCollectOnCardSave } from "@/services/billing.service";

const creds = (merchantId: string | null, locationId: string): SquareCreds => ({ accessToken: `token-${locationId}`, locationId, merchantId }) as SquareCreds;
const LOU = creds("M_LOU", "sq_lou");
const CLK = creds("M_CLK", "sq_clk");
const accounts = [
  { locationId: "loc_lou", merchantId: "M_LOU", creds: LOU },
  { locationId: "loc_clk", merchantId: "M_CLK", creds: CLK },
];

describe("routeCardToAccount", () => {
  it("charges a card through the member's own location when the card's account was never recorded", () => {
    expect(routeCardToAccount({ homeLocationId: "loc_lou", home: LOU, cardMerchantId: null, accounts: [] })).toEqual({ ok: true, creds: LOU, viaOtherAccount: false });
  });

  it("charges a card held in the home account through the home account", () => {
    expect(routeCardToAccount({ homeLocationId: "loc_lou", home: LOU, cardMerchantId: "M_LOU", accounts })).toEqual({ ok: true, creds: LOU, viaOtherAccount: false });
  });

  it("charges a card held in another location's account through that account", () => {
    expect(routeCardToAccount({ homeLocationId: "loc_lou", home: LOU, cardMerchantId: "M_CLK", accounts })).toEqual({ ok: true, creds: CLK, viaOtherAccount: true });
  });

  it("still reaches the card's account when the home location has no Square connection", () => {
    expect(routeCardToAccount({ homeLocationId: "loc_new", home: null, cardMerchantId: "M_CLK", accounts })).toEqual({ ok: true, creds: CLK, viaOtherAccount: true });
  });

  it("refuses, rather than try the wrong account, when the card's account is no longer connected", () => {
    expect(routeCardToAccount({ homeLocationId: "loc_lou", home: LOU, cardMerchantId: "M_GONE", accounts })).toEqual({ ok: false, reason: SQUARE_CARD_ACCOUNT_GONE });
  });

  it("says Square is not connected when there is nothing to charge through", () => {
    expect(routeCardToAccount({ homeLocationId: "loc_new", home: null, cardMerchantId: null, accounts })).toEqual({ ok: false, reason: SQUARE_NOT_CONNECTED });
    expect(routeCardToAccount({ homeLocationId: "loc_new", home: null, cardMerchantId: "M_GONE", accounts })).toEqual({ ok: false, reason: SQUARE_NOT_CONNECTED });
  });

  it("learns the home account id from the connected accounts when the credentials do not carry it", () => {
    const bare = creds(null, "sq_lou");
    const list = [{ locationId: "loc_lou", merchantId: "M_LOU", creds: bare }, accounts[1]];
    expect(routeCardToAccount({ homeLocationId: "loc_lou", home: bare, cardMerchantId: "M_LOU", accounts: list })).toEqual({ ok: true, creds: bare, viaOtherAccount: false });
    expect(routeCardToAccount({ homeLocationId: "loc_lou", home: bare, cardMerchantId: "M_CLK", accounts: list })).toEqual({ ok: true, creds: CLK, viaOtherAccount: true });
  });

  it("falls back to the home credentials when it cannot tell which account they are", () => {
    const bare = creds(null, "sq_env");
    expect(routeCardToAccount({ homeLocationId: "loc_lou", home: bare, cardMerchantId: "M_X", accounts: [] })).toEqual({ ok: true, creds: bare, viaOtherAccount: false });
  });
});

describe("shouldCollectOnCardSave", () => {
  it("collects overdue invoices when a card is saved in normal running", () => {
    expect(shouldCollectOnCardSave(undefined, false)).toBe(true);
  });

  it("does not collect while GymDesk is still the billing system", () => {
    expect(shouldCollectOnCardSave(undefined, true)).toBe(false);
  });

  it("does what staff explicitly asked either way", () => {
    expect(shouldCollectOnCardSave(true, true)).toBe(true);
    expect(shouldCollectOnCardSave(false, false)).toBe(false);
  });
});
