import { Card, PageHeader } from "@/components/ui";
import { Stat, num } from "@/components/admin/overview/parts";
import { SurveyClient } from "@/components/admin/bay-surveys/SurveyClient";
import { getAccessibleLocationIds, getCurrentAdmin } from "@/lib/access";
import { baySurveyStats, listBaySurveys } from "@/services/bay-check.service";

export const dynamic = "force-dynamic";

/**
 * Notifications -> Surveys: what groups reported about their bay when they
 * signed in at the kiosk, from every location the admin can manage. A survey
 * with an answer that needs an action (cleaning, something left behind,
 * damage) is flagged, and counted in the menu, until it is marked handled.
 */
export default async function SurveysPage({ searchParams }: { searchParams: Promise<{ focus?: string }> }) {
  const [admin, { focus }] = await Promise.all([getCurrentAdmin(), searchParams]);
  if (!admin) return null;
  const ids = await getAccessibleLocationIds();
  const [items, stats] = await Promise.all([listBaySurveys(ids).catch(() => null), baySurveyStats(ids).catch(() => null)]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Surveys"
        description="After signing in at a bay, each group is asked whether the bay is clean, whether anything was left behind, and whether everything works. A survey that needs someone to do something is flagged here until it is marked handled."
      />
      {!items ? (
        <Card>
          <p className="text-apple-sm text-apple-text-secondary">The surveys could not be loaded just now. Refresh the page to try again.</p>
        </Card>
      ) : (
        <>
          {stats && (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Need action" value={num(stats.open)} tone={stats.open ? "orange" : "green"} />
              <Stat label="Cleaning" value={num(stats.openCleaning)} tone={stats.openCleaning ? "orange" : undefined} hint="Waiting" />
              <Stat label="Left behind" value={num(stats.openLeftBehind)} tone={stats.openLeftBehind ? "orange" : undefined} hint="Waiting" />
              <Stat label="Damage" value={num(stats.openDamage)} tone={stats.openDamage ? "red" : undefined} hint="Waiting" />
              <Stat label="Surveys, last 7 days" value={num(stats.week)} hint={stats.week ? `${num(stats.weekFlagged)} flagged` : undefined} />
              <Stat label="Surveys, all time" value={num(stats.total)} />
            </dl>
          )}
          <SurveyClient initialItems={items} focusId={focus ?? null} showLocation={ids.length > 1} />
        </>
      )}
    </div>
  );
}
