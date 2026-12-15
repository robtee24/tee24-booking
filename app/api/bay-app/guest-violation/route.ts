import { NextResponse } from 'next/server';
import { BayPlayersError, recordGuestViolation } from '@/services/bay-players.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/bay-app/guest-violation
 *   { deviceId, bookingId?, screen: 'SETUP'|'ROUND', action: 'PROCEEDED'|'EXITED'|'AUTHORIZED', playerCount, allowedPlayers,
 *     evidence?: { at, w, h, playerCount, rows: [{ text, x, y, w, h }], image: { mime, base64 } | null, error? } }
 *
 * The kiosk's too-many-players modal was answered: the player pressed
 * "System Mistake" (kiosk 1.5+, flagged for manual review; worded "This is a
 * mistake, all players are authorized" in 1.5.6 and "Additional players are
 * authorized" before), ticked
 * "I understand" and proceeded (kiosks up to 1.4.x), or chose to exit the game
 * (no charge). Either way the admin inbox gets a timestamped alert.
 *
 * `evidence` (kiosk 1.5.6+) is the screenshot of GSPro the kiosk counted the
 * players in, and the rows of the player list it counted. It is kept with the
 * alert and shown under Admin -> Unauthorized Players.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const deviceId = String(body.deviceId ?? '').trim();
    if (!deviceId) return NextResponse.json({ error: 'deviceId required' }, { status: 400 });
    const screen = String(body.screen ?? '').toUpperCase() === 'ROUND' ? 'ROUND' : 'SETUP';
    const rawAction = String(body.action ?? '').toUpperCase();
    const action = rawAction === 'EXITED' ? 'EXITED' : rawAction === 'AUTHORIZED' ? 'AUTHORIZED' : 'PROCEEDED';
    const playerCount = Number(body.playerCount);
    const allowedPlayers = Number(body.allowedPlayers);
    if (!Number.isFinite(playerCount) || !Number.isFinite(allowedPlayers)) {
      return NextResponse.json({ error: 'playerCount and allowedPlayers required' }, { status: 400 });
    }
    const result = await recordGuestViolation({
      deviceId,
      bookingId: body.bookingId ? String(body.bookingId) : null,
      screen,
      action,
      playerCount,
      allowedPlayers,
      evidence: body.evidence,
    });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof BayPlayersError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    console.error('[bay-app/guest-violation]', e);
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Server error' }, { status: 500 });
  }
}
