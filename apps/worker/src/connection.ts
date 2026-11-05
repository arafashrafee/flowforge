import { Redis, type Redis as RedisClient } from "ioredis";

/**
 * Shared Redis connection factory for BullMQ.
 *
 * BullMQ workers use blocking connections; ioredis needs
 * `maxRetriesPerRequest: null` for those, otherwise every blocking
 * command errors after the retry limit. Queue producers may use the
 * same options safely.
 */
export function createRedisConnection(redisUrl: string): RedisClient {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    // Keep the process from being torn down mid-flight on reconnects
    lazyConnect: false,
  });
}
