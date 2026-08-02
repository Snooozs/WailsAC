import { db } from "@wails/database";
import { authRedis } from "./routes/auth.js";
import { ingressDownstreamSubscriber, ingressRedis } from "./ws.js";

const READINESS_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("readiness_timeout")), READINESS_TIMEOUT_MS);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

export async function checkIngressReadiness(): Promise<boolean> {
  try {
    await withTimeout(Promise.all([
      db.$queryRawUnsafe<Array<{ installationKeyId: string | null }>>(
        'SELECT "installationKeyId" FROM "licenses" LIMIT 0'
      ),
      ingressRedis.ping(),
      authRedis.ping(),
      ingressDownstreamSubscriber.ping(),
    ]));
    return true;
  } catch {
    return false;
  }
}
