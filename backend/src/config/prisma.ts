import { PrismaClient } from "../generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

// Default pg.Pool size is 10 — too tight once many recharges land concurrently (each
// holds a connection for the duration of its $transaction). 20 gives real headroom
// without exhausting Postgres's own default max_connections (100).
// DB_POOL_SIZE raises it on a bigger server (keep pool × API processes below max_connections).
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DB_POOL_SIZE) || 20 });

export const prisma = new PrismaClient({ adapter });
