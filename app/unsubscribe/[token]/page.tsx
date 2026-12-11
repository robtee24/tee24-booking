/**
 * /unsubscribe/[token] — where the "Unsubscribe" link in a Tee24 email lands. No login needed, so it
 * works for cancelled members and guests too. Opening the page changes nothing; the button does.
 */
import type { Metadata } from "next";
import { getPrisma } from "@/lib/db";
import { maskEmail, verifyUnsubscribeToken } from "@/lib/unsubscribe-link";
import { UnsubscribeClient } from "./UnsubscribeClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Email preferences · Tee24", robots: { index: false, follow: false } };

export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const memberId = verifyUnsubscribeToken(decodeURIComponent(token));
  const member = memberId
    ? await getPrisma().member.findUnique({ where: { id: memberId }, select: { email: true, optInEmailMarketing: true } })
    : null;

  return (
    <div className="min-h-screen bg-apple-bg py-16">
      <div className="mx-auto max-w-md px-4">
        <div className="rounded-apple border border-apple-border bg-white p-6 text-center shadow-apple">
          {!member ? (
            <>
              <h1 className="text-apple-xl font-semibold text-apple-text">This link isn&apos;t valid</h1>
              <p className="mt-2 text-apple-sm text-apple-text-secondary">Use the unsubscribe link at the bottom of the most recent email from Tee24, or reply to that email and we&apos;ll take you off the list.</p>
            </>
          ) : (
            <UnsubscribeClient token={token} email={maskEmail(member.email)} subscribed={member.optInEmailMarketing} />
          )}
        </div>
      </div>
    </div>
  );
}
