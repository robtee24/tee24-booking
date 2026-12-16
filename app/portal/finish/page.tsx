import { redirect } from "next/navigation";
import { getCurrentMember, getMemberSession } from "@/lib/member-session";
import { getFamilySetupView } from "@/services/family-invite.service";
import { sanitizeDocHtml } from "@/services/portal.service";
import { FinishSetupClient } from "./FinishSetupClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Finish setting up" };

/**
 * Where a family member lands after signing in with the number a team member added them with
 * (services/family-invite.service.ts). They fill in their own details and sign the waiver; that
 * starts their membership. Sits outside the clubhouse layout, which sends them here until it is done.
 */
export default async function FinishSetupPage() {
  const [member, session] = await Promise.all([getCurrentMember(), getMemberSession()]);
  if (!member) redirect("/portal/login?next=/portal/finish");
  const view = await getFamilySetupView(member.id);
  if (!view) redirect("/portal");
  view.documents = view.documents.map((d) => ({ ...d, bodyHtml: sanitizeDocHtml(d.bodyHtml) }));

  return (
    <div className="min-h-screen bg-[#f3f7f4]">
      <header className="bg-[#0b3d2e] bg-[radial-gradient(ellipse_at_top_left,_rgba(34,197,94,0.35),_transparent_55%)] text-white">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-4 px-4 py-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/tee24-logo.png" alt="Tee24 Indoor Golf Center" className="h-12 w-auto" />
          <a href="/portal/logout" className="rounded-apple-pill px-3 py-1.5 text-apple-sm text-white/70 transition-colors hover:bg-white/10 hover:text-white">Sign out</a>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6">
        <FinishSetupClient view={view} canEdit={session?.role !== "IMPERSONATED"} />
      </main>
    </div>
  );
}
