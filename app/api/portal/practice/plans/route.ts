// GET /api/portal/practice/plans — every practice plan the member has had (current and earlier versions)
import { listPlans } from "@/services/mobile-practice.service";
import { ok, withPortalMember } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withPortalMember("practice/plans", async (_req, auth) => ok(await listPlans(auth.memberId)));
