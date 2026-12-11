// GET /api/portal/practice/plans/:id — one practice plan in full, current or earlier
import { getPlan } from "@/services/mobile-practice.service";
import { ok, withPortalMember } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = withPortalMember<Ctx>("practice/plan", async (_req, auth, ctx) => {
  const { id } = await ctx.params;
  return ok(await getPlan(auth.memberId, id));
});
