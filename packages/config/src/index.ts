import { z } from "zod";

const nonEmpty = z.string().trim().min(1);
const emailLike = z
  .string()
  .trim()
  .regex(/^[^\s@]+@[^\s@]+$/, "Invalid email address");

const webSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  APP_BASE_URL: z.string().url(),
  DATABASE_URL: nonEmpty,
  DATABASE_URL_MIGRATOR: nonEmpty,
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  SESSION_SECRET: z.string().min(32),
  APPOINTMENT_TOKEN_SECRET: z.string().min(32),
  CUSTOMER_LINK_SECRET: z.string().min(32),
  WHATSAPP_PROVIDER: z.enum(["log", "meta_cloud"]),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  PLATFORM_BOOTSTRAP_EMAIL: emailLike.optional(),
  PLATFORM_BOOTSTRAP_PASSWORD: z.string().min(10).optional(),
  PLATFORM_BOOTSTRAP_NAME: z.string().trim().min(1).default("Platform Admin"),
});

const workerSchema = webSchema.omit({ DATABASE_URL_MIGRATOR: true }).extend({
  WORKER_DATABASE_POOL_MAX: z.coerce.number().int().positive().default(5),
});

export type WebEnv = z.infer<typeof webSchema>;
export type WorkerEnv = z.infer<typeof workerSchema>;

function rejectDevSecrets(values: string[]) {
  if (process.env.ENFORCE_PROD_SECRETS !== "true") return;
  if (values.some((value) => value.includes("devonly_"))) {
    throw new Error("Refusing development secrets while ENFORCE_PROD_SECRETS=true");
  }
}

export function loadWebEnv(source: NodeJS.ProcessEnv = process.env): WebEnv {
  const env = webSchema.parse(source);
  rejectDevSecrets([
    env.DATABASE_URL,
    env.DATABASE_URL_MIGRATOR,
    env.SESSION_SECRET,
    env.APPOINTMENT_TOKEN_SECRET,
    env.CUSTOMER_LINK_SECRET,
    env.PLATFORM_BOOTSTRAP_PASSWORD ?? "",
  ]);
  return env;
}

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const env = workerSchema.parse(source);
  rejectDevSecrets([
    env.DATABASE_URL,
    env.SESSION_SECRET,
    env.APPOINTMENT_TOKEN_SECRET,
    env.CUSTOMER_LINK_SECRET,
  ]);
  return env;
}

export function logEvent(
  service: "web" | "worker",
  level: "debug" | "info" | "warn" | "error",
  msg: string,
  extra: Record<string, string | number | boolean | null> = {},
) {
  console.log(
    JSON.stringify({
      time: new Date().toISOString(),
      level,
      msg,
      service,
      ...extra,
    }),
  );
}
