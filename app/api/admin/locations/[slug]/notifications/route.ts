// app/api/admin/locations/[slug]/notifications/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getPrisma } from '@/lib/db';
import { MERGE_FIELDS } from "@/lib/template-vars";
import { requireLocationAdminApi } from "@/lib/api-auth";
import { cancellationTextSetting } from "@/lib/booking-cancellation";

export const dynamic = 'force-dynamic';

const CHANNEL = { EMAIL: 'EMAIL', TEXT: 'TEXT' } as const;
const KIND = { CONFIRMATION: 'CONFIRMATION', NOTIFICATION: 'NOTIFICATION', CHANGE: 'CHANGE', CANCELLATION: 'CANCELLATION' } as const;

// GET: load current config
export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ slug: string }> } // In Next.js 16, params is a Promise
) {
  try {
    const { slug } = await ctx.params;
    const guard = await requireLocationAdminApi({ locationSlug: slug });
    if (!guard.ok) return guard.response; // Await it
    if (!slug) {
      return NextResponse.json({ error: 'Missing location slug' }, { status: 400 });
    }

    const location = await getPrisma().location.findUnique({
      where: { slug },
      select: { id: true, name: true, slug: true },
    });
    if (!location) {
      return NextResponse.json({ error: 'Location not found' }, { status: 404 });
    }

    const rows = await getPrisma().notification.findMany({
      where: { locationId: location.id },
      orderBy: [
        { kind: 'asc' },
        { channel: 'asc' },
        { order: 'asc' },
        { hoursBefore: 'asc' },
      ],
      select: {
        id: true,
        kind: true,
        channel: true,
        hoursBefore: true,
        enabled: true,
        template: true,
        order: true,
      },
    });

    // confirmations
    const confEmail = rows.find(
      (r) =>
        r.kind === KIND.CONFIRMATION &&
        r.channel === CHANNEL.EMAIL &&
        r.hoursBefore === 0
    );
    const confText = rows.find(
      (r) =>
        r.kind === KIND.CONFIRMATION &&
        r.channel === CHANNEL.TEXT &&
        r.hoursBefore === 0
    );

    // scheduled
    const scheduledEmails = rows
      .filter(
        (r) =>
          r.kind === KIND.NOTIFICATION &&
          r.channel === CHANNEL.EMAIL &&
          r.hoursBefore > 0
      )
      .map(({ id, hoursBefore, enabled, template, order }) => ({
        id,
        offsetHours: hoursBefore,
        enabled,
        template,
        orderIndex: order,
      }));

    const scheduledTexts = rows
      .filter(
        (r) =>
          r.kind === KIND.NOTIFICATION &&
          r.channel === CHANNEL.TEXT &&
          r.hoursBefore > 0
      )
      .map(({ id, hoursBefore, enabled, template, order }) => ({
        id,
        offsetHours: hoursBefore,
        enabled,
        template,
        orderIndex: order,
      }));

    // Change notifications
    const changeEmail = rows.find(
      (r) => r.kind === KIND.CHANGE && r.channel === CHANNEL.EMAIL
    );
    const changeText = rows.find(
      (r) => r.kind === KIND.CHANGE && r.channel === CHANNEL.TEXT
    );

    // Cancellation text: a location that has never saved one gets the default, on.
    const cancelText = cancellationTextSetting(
      rows.find((r) => r.kind === KIND.CANCELLATION && r.channel === CHANNEL.TEXT)
    );

    return NextResponse.json({
      location,
      confirmations: {
        email: {
          enabled: confEmail?.enabled ?? false,
          template: confEmail?.template ?? '',
        },
        sms: {
          enabled: confText?.enabled ?? false,
          template: confText?.template ?? '',
        },
      },
      notifications: {
        emails: scheduledEmails,
        texts: scheduledTexts,
      },
      changeNotifications: {
        email: {
          enabled: changeEmail?.enabled ?? false,
          template: changeEmail?.template ?? '',
        },
        sms: {
          enabled: changeText?.enabled ?? false,
          template: changeText?.template ?? '',
        },
      },
      cancellationNotifications: {
        sms: { enabled: cancelText.enabled, template: cancelText.template },
      },
      mergeFields: MERGE_FIELDS,
    });
  } catch (e) {
    console.error('GET notifications error', e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}

// POST: replace all notifications for a location
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await ctx.params;
    const guard = await requireLocationAdminApi({ locationSlug: slug });
    if (!guard.ok) return guard.response;
    if (!slug) {
      return NextResponse.json({ error: 'Missing location slug' }, { status: 400 });
    }

    const location = await getPrisma().location.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!location) {
      return NextResponse.json({ error: 'Location not found' }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const cEmail = body?.confirmations?.email ?? { enabled: false, template: '' };
    const cSms = body?.confirmations?.sms ?? { enabled: false, template: '' };
    const nEmails: any[] = Array.isArray(body?.notifications?.emails)
      ? body.notifications.emails
      : [];
    const nTexts: any[] = Array.isArray(body?.notifications?.texts)
      ? body.notifications.texts
      : [];
    const chEmail = body?.changeNotifications?.email ?? { enabled: false, template: '' };
    const chSms = body?.changeNotifications?.sms ?? { enabled: false, template: '' };
    // A page loaded before this setting existed saves without it: keep the default rather than switch it off.
    const cancelSms = cancellationTextSetting(body?.cancellationNotifications?.sms
      ? { enabled: !!body.cancellationNotifications.sms.enabled, template: String(body.cancellationNotifications.sms.template ?? '') }
      : null);

    await getPrisma().$transaction(async (tx) => {
      await tx.notification.deleteMany({ where: { locationId: location.id } });

      const data = [
        // confirmations
        {
          locationId: location.id,
          kind: KIND.CONFIRMATION,
          channel: CHANNEL.EMAIL,
          hoursBefore: 0,
          enabled: !!cEmail.enabled,
          template: String(cEmail.template ?? ''),
          order: 0,
        },
        {
          locationId: location.id,
          kind: KIND.CONFIRMATION,
          channel: CHANNEL.TEXT,
          hoursBefore: 0,
          enabled: !!cSms.enabled,
          template: String(cSms.template ?? ''),
          order: 0,
        },
        // change notifications
        {
          locationId: location.id,
          kind: KIND.CHANGE,
          channel: CHANNEL.EMAIL,
          hoursBefore: 0,
          enabled: !!chEmail.enabled,
          template: String(chEmail.template ?? ''),
          order: 0,
        },
        {
          locationId: location.id,
          kind: KIND.CHANGE,
          channel: CHANNEL.TEXT,
          hoursBefore: 0,
          enabled: !!chSms.enabled,
          template: String(chSms.template ?? ''),
          order: 0,
        },
        // cancellation text
        {
          locationId: location.id,
          kind: KIND.CANCELLATION,
          channel: CHANNEL.TEXT,
          hoursBefore: 0,
          enabled: cancelSms.enabled,
          template: cancelSms.template,
          order: 0,
        },
        // scheduled emails
        ...nEmails.map((n, idx) => ({
          locationId: location.id,
          kind: KIND.NOTIFICATION,
          channel: CHANNEL.EMAIL,
          hoursBefore: Number(n.offsetHours ?? 0),
          enabled: !!n.enabled,
          template: String(n.template ?? ''),
          order: Number(n.orderIndex ?? idx),
        })),
        // scheduled texts
        ...nTexts.map((n, idx) => ({
          locationId: location.id,
          kind: KIND.NOTIFICATION,
          channel: CHANNEL.TEXT,
          hoursBefore: Number(n.offsetHours ?? 0),
          enabled: !!n.enabled,
          template: String(n.template ?? ''),
          order: Number(n.orderIndex ?? idx),
        })),
      ];

      await tx.notification.createMany({ data });
    });

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error('POST notifications error', e);
    return NextResponse.json(
      { error: e?.message ?? 'Server error' },
      { status: 500 }
    );
  }
}