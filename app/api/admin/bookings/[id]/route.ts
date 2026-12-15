// app/api/admin/bookings/[id]/route.ts
import { NextRequest, NextResponse } from "next/server";
import { adminUpdateBooking, cancelBooking } from "@/services/booking.service";
import { requireLocationAdminApi } from "@/lib/api-auth";
import { getPrisma } from "@/lib/db";

async function guardBooking(id: string) {
  const booking = await getPrisma().booking.findUnique({ where: { id }, select: { locationId: true } });
  if (!booking) return { ok: false as const, response: new NextResponse("Booking not found", { status: 404 }) };
  return requireLocationAdminApi({ locationId: booking.locationId });
}

export const dynamic = "force-dynamic";

// PATCH /api/admin/bookings/[id] – Update booking (time, bay, customer info)
export async function PATCH(req: NextRequest) {
  try {
    const id = req.nextUrl.pathname.split("/").pop();

    if (!id || id === "[id]") {
      return new NextResponse("Invalid or missing booking ID", { status: 400 });
    }

    const guard = await guardBooking(id);
    if (!guard.ok) return guard.response;

    const body = await req.json();

    const updated = await adminUpdateBooking({
      bookingId: id,
      startLocal: body.startLocal,
      endLocal: body.endLocal,
      bayId: body.bayId,
      firstName: body.firstName !== undefined ? body.firstName?.trim() : undefined,
      lastName: body.lastName !== undefined ? (body.lastName?.trim() || undefined) : undefined,
      email: body.email !== undefined ? (body.email?.trim() || null) : undefined,
      phone: body.phone !== undefined ? (body.phone?.trim() || null) : undefined,
    });

    return NextResponse.json(updated);
  } catch (err: any) {
    console.error("[PATCH /api/admin/bookings/[id]] Error:", err);

    if (err.message?.toLowerCase().includes("overlap") || err.message?.toLowerCase().includes("conflict")) {
      return new NextResponse(err.message, { status: 409 });
    }

    return new NextResponse(err.message || "Failed to update booking", { status: 400 });
  }
}

// DELETE /api/admin/bookings/[id] – Cancel booking
export async function DELETE(req: NextRequest) {
  try {
    const id = req.nextUrl.pathname.split("/").pop();

    if (!id || id === "[id]") {
      return new NextResponse("Invalid or missing booking ID", { status: 400 });
    }

    const guard = await guardBooking(id);
    if (!guard.ok) return guard.response;

    await cancelBooking(id, { via: "ADMIN", adminId: guard.admin.id });
    return new NextResponse(null, { status: 204 });
  } catch (err: any) {
    console.error("[DELETE /api/admin/bookings/[id]] Error:", err);
    return new NextResponse(err.message || "Failed to cancel booking", { status: 400 });
  }
}