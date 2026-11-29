// lib/prisma.ts
//
// Thin alias over lib/db.ts so the whole app shares ONE PrismaClient (and one
// connection pool) per process. Keeping a second client here used to double the
// number of Postgres connections each serverless instance held open.
import { getPrisma } from "@/lib/db";

export const prisma = getPrisma();

export default prisma;
