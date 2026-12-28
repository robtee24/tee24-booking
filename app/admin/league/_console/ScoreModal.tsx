"use client";

import { useRef, useState } from "react";
import { Button, Modal, Select, formatMoney } from "@/components/ui";
import type { Run } from "./shared";

export type ScoreModalState =
  /** Correct the holes of a score that is already in. */
  | { mode: "edit"; scoreId: string; playerName: string; weekNumber: number; holes: number[]; par?: number[] | null; final: boolean }
  /**
   * Enter a score for a player who has none that week. `imageId`: the
   * screenshot of a kiosk scorecard the bay could not read, shown to type the
   * score from; `play` is what the player chose at the kiosk.
   */
  | { mode: "enter"; weekId: string | null; playerId: string | null; play?: "MONEY" | "FREE"; imageId?: string | null };

type WeekOpt = { id: string; weekNumber: number; courseName: string | null; status: string };
type PlayerOpt = { id: string; name: string; isMinor: boolean; active: boolean };

/**
 * Enter or correct an 18-hole score. Typing a hole moves to the next box.
 * `taken` holds "weekId|playerId" for every score that already exists.
 */
type Props = { state: ScoreModalState | null; onClose: () => void; league: { id: string; weeklyFeeCents: number; minorAge: number }; weeks: WeekOpt[]; players: PlayerOpt[]; taken: Set<string>; run: Run; busy: string | null };

/** Mounted fresh each time it is opened, so the boxes always start from what was asked for. */
export function ScoreModal(props: Props) {
  return props.state ? <ScoreModalOpen {...props} state={props.state} /> : null;
}

function ScoreModalOpen({ state, onClose, league, weeks, players, taken, run, busy }: Props & { state: ScoreModalState }) {
  // A week that is final can't take a new score (only corrections to the ones it has).
  const openWeeks = weeks.filter((w) => w.status !== "FINAL");
  const [holes, setHoles] = useState<string[]>(() => (state.mode === "edit" ? state.holes.map(String) : Array(18).fill("")));
  const [weekId, setWeekId] = useState(() => (state.mode === "enter" ? (openWeeks.find((w) => w.id === state.weekId) ?? openWeeks.find((w) => w.status === "OPEN") ?? openWeeks[0])?.id ?? "" : ""));
  const [playerId, setPlayerId] = useState(() => (state.mode === "enter" ? state.playerId ?? "" : ""));
  const [play, setPlay] = useState<"MONEY" | "FREE">(state.mode === "enter" && state.play === "FREE" ? "FREE" : "MONEY");
  const fromCard = state.mode === "enter" && state.imageId ? state.imageId : null;
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  const enter = state.mode === "enter";
  const available = players.filter((p) => p.active && !taken.has(`${weekId}|${p.id}`));
  const player = players.find((p) => p.id === playerId) ?? null;
  const nums = holes.map((h) => Number(h));
  const complete = nums.every((n) => Number.isInteger(n) && n >= 1 && n <= 15);
  const out = nums.slice(0, 9).reduce((a, n) => a + (n || 0), 0);
  const inn = nums.slice(9).reduce((a, n) => a + (n || 0), 0);
  const alreadyIn = enter && !!playerId && taken.has(`${weekId}|${playerId}`);
  const canSave = complete && (!enter || (!!weekId && !!playerId && !alreadyIn));

  function setHole(i: number, raw: string) {
    const v = raw.replace(/\D/g, "").slice(0, 2);
    setHoles((cur) => cur.map((h, j) => (j === i ? v : h)));
    // One digit 2-9 is a finished hole; "1" may be the start of 10-15.
    if (v.length === 2 || (v.length === 1 && v !== "1")) boxes.current[i + 1]?.focus();
  }

  async function save() {
    if (!canSave) return;
    const r =
      state.mode === "edit"
        ? await run("score", { action: "review-score", scoreId: state.scoreId, status: "ACCEPTED", holes: nums }, state.final ? "Score corrected · week recomputed" : "Score corrected")
        : await run("score", { action: "set-score", leagueId: league.id, weekId, playerId, holes: nums, play }, (j) => {
            const entry = (j.entry as { status?: string } | undefined)?.status;
            return entry === "PAID" ? `Score entered · ${formatMoney(league.weeklyFeeCents)} buy-in charged` : entry === "FREE" ? "Score entered · playing for free" : entry === "FAILED" ? "Score entered, but the buy-in could not be charged. Fix it on the Scores tab." : "Score entered";
          });
    if (r) onClose();
  }

  const row = (from: number) => (
    <div className="grid grid-cols-10 gap-1">
      {Array.from({ length: 9 }, (_, k) => from + k).map((i) => {
        const par = state.mode === "edit" ? state.par?.[i] : undefined;
        return (
          <label key={i} className="text-center text-[10px] text-apple-text-tertiary">
            {i + 1}
            {par != null ? <span className="ml-0.5 text-[9px]">p{par}</span> : null}
            <input
              ref={(el) => { boxes.current[i] = el; }}
              className="mt-0.5 w-full rounded border border-apple-border px-1 py-1.5 text-center text-apple-sm tabular-nums focus:border-apple-blue focus:outline-none"
              inputMode="numeric"
              value={holes[i]}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setHole(i, e.target.value)}
            />
          </label>
        );
      })}
      <div className="text-center text-[10px] text-apple-text-tertiary">
        {from === 0 ? "OUT" : "IN"}
        <div className="mt-0.5 rounded bg-apple-fill-secondary px-1 py-1.5 text-apple-sm font-semibold tabular-nums text-apple-text">{from === 0 ? out : inn}</div>
      </div>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      wide={!!fromCard}
      title={state.mode === "edit" ? `Correct score · ${state.playerName} · week ${state.weekNumber}` : fromCard ? "Enter the score from the screenshot" : "Enter a score"}
      description={state.mode === "edit" ? (state.final ? "This week is closed. Saving recomputes its ranks, points, team matches and winnings." : undefined) : fromCard ? "The bay could not read this score. Type it in from the player's row in the screenshot; the screenshot stays attached to the score." : "For a round staff are entering by hand. The player needs no kiosk submission."}
      footer={
        <div className="flex items-center justify-between gap-2">
          <div className="text-apple-sm text-apple-text-secondary">Total <b className="text-apple-text">{out + inn}</b></div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button loading={busy === "score"} disabled={!canSave} onClick={save}>{state.mode === "edit" ? "Save score" : play === "FREE" || player?.isMinor ? "Save score" : `Save and charge ${formatMoney(league.weeklyFeeCents)}`}</Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        {fromCard ? (
          <a href={`/api/admin/league/image?id=${fromCard}`} target="_blank" rel="noreferrer" title="Open the screenshot full size in a new tab">
            {/* eslint-disable-next-line @next/next/no-img-element -- served from the admin API, not a static asset */}
            <img src={`/api/admin/league/image?id=${fromCard}`} alt="The scorecard as the bay showed it" className="w-full rounded-apple-sm border border-apple-border" />
            <span className="mt-1 block text-apple-xs text-apple-blue">Open the screenshot full size</span>
          </a>
        ) : null}
        {enter ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Select label="Week" value={weekId} onChange={(e) => setWeekId(e.target.value)}>
              {openWeeks.length === 0 ? <option value="">No week is open</option> : null}
              {openWeeks.map((w) => <option key={w.id} value={w.id}>Week {w.weekNumber}{w.courseName ? ` · ${w.courseName}` : ""}{w.status === "CLOSED" ? " (deadline passed)" : w.status === "UPCOMING" ? " (played ahead)" : ""}</option>)}
            </Select>
            <Select label="Player" value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
              <option value="">Choose a player</option>
              {available.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
        ) : null}
        {alreadyIn ? <p className="text-apple-xs text-apple-red">{player?.name} already has a score for this week. Correct it from the Scores tab.</p> : null}
        {row(0)}
        {row(9)}
        {!complete && holes.some((h) => h !== "") ? <p className="text-apple-xs text-apple-text-tertiary">Every hole needs a score from 1 to 15.</p> : null}
        {enter && player ? (
          player.isMinor ? (
            <p className="text-apple-xs text-apple-text-secondary">Under {league.minorAge}: plays free, not eligible for money.</p>
          ) : (
            <Select label="This week the player is" value={play} onChange={(e) => setPlay(e.target.value === "FREE" ? "FREE" : "MONEY")}>
              <option value="MONEY">Playing for money: charge the {formatMoney(league.weeklyFeeCents)} buy-in to the card on file now</option>
              <option value="FREE">Playing for free: no charge, not eligible for winnings</option>
            </Select>
          )
        ) : null}
      </div>
    </Modal>
  );
}
