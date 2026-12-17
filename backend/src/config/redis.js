import Redis from "ioredis";

export let redis = null;
export let pubClient = null;
export let subClient = null;

function attachListeners(client, name) {
    client.on("ready", () => {
        console.log(`Redis [${name}] ready`);
    });

    // Every ioredis client must handle "error" so transient outages log instead of crashing Node.
    client.on("error", (err) => {
        console.error(`Redis [${name}] error:`, err.message);
    });

    client.on("reconnecting", (delayMs) => {
        console.warn(`Redis [${name}] reconnecting in ${delayMs}ms...`);
    });
}

export async function connectRedis() {
    const url = process.env.REDIS_URL;
    if (!url) {
        throw new Error("REDIS_URL is not set in environment variables");
    }

    const baseOptions = {
        lazyConnect: true,
        retryStrategy(times) {
            return Math.min(times * 200, 3000);
        }
    };

    // General-purpose client for app commands (cache, presence, rate limiting).
    // Low maxRetriesPerRequest ensures commands fail fast during outages so callers can fall back.
    redis = new Redis(url, {
        ...baseOptions,
        maxRetriesPerRequest: 2
    });

    // Dedicated Pub/Sub pair for @socket.io/redis-adapter.
    // A subscribed connection cannot execute regular commands, so pub and sub must be separate.
    pubClient = new Redis(url, {
        ...baseOptions,
        maxRetriesPerRequest: null
    });
    subClient = pubClient.duplicate();

    attachListeners(redis, "app");
    attachListeners(pubClient, "pub");
    attachListeners(subClient, "sub");

    await Promise.all([
        redis.connect(),
        pubClient.connect(),
        subClient.connect()
    ]);

    return { redis, pubClient, subClient };
}

export function isRedisReady() {
    return redis?.status === "ready";
}

export async function closeRedis() {
    const clients = [redis, pubClient, subClient].filter(Boolean);
    await Promise.allSettled(
        clients.map((client) =>
            client.status === "ready" ? client.quit() : client.disconnect()
        )
    );
}
