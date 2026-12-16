import { Card } from "@/components/ui";
import { Stat, num } from "@/components/admin/overview/parts";
import { SurveyClient } from "@/components/admin/bay-surveys/SurveyClient";
import { baySurveyStats, listBaySurveys, type BaySurveyItem } from "@/services/bay-check.service";
import { safe, type ViewProps } from "./shared";

/**
 * What groups reported about their bay when they signed in at the kiosk, from
 * every location the admin can manage. A survey with an answer that needs an
 * action (cleaning, something left behind, damage) is flagged until it is
 * marked handled.
 */
export async function SurveyView({ locations, now, focusId }: ViewProps & { focusId: string | null }) {
  const ids = locations.map((l) => l.id);
  const [items, stats] = await Promise.all([
    safe("bay surveys", () => listBaySurveys(ids), null as BaySurveyItem[] | null),
    safe("bay survey stats", () => baySurveyStats(ids, now), null as Awaited<ReturnType<typeof baySurveyStats>> | null),
  ]);
  if (!items) {
    return (
      <Card>
        <p className="text-apple-sm text-apple-text-secondary">The surveys could not be loaded just now. Refresh the page to try again.</p>
      </Card>
    );
  }
  return (
    <div className="space-y-6">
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
      <SurveyClient initialItems={items} focusId={focusId} showLocation={locations.length > 1} />
    </div>
  );
}
