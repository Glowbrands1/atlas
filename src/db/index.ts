import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const connectionString =
  process.env.DATABASE_URL ?? "postgres://atlas:atlas_dev@localhost:5432/atlas";

// postgres-js works for both local Postgres and Neon (serverless-friendly settings)
const client = postgres(connectionString, { max: 5 });

export const db = drizzle(client, { schema });
export * from "./schema";
