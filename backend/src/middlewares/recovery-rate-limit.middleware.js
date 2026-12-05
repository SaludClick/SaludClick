const crypto = require("node:crypto");

const windowMs = 15 * 60 * 1000;
const maxClients = 10000;
const REDIS_INCREMENT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }
`;

let redisClient;
let redisConnect;

async function incrementRedis(key, ttlMs) {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) throw new Error("Redis rate-limit store is not configured.");
    if (!redisClient) {
        const { createClient } = require("redis");
        redisClient = createClient({
            url: redisUrl,
            disableOfflineQueue: true,
            socket: { connectTimeout: 3000, reconnectStrategy: false }
        });
        redisClient.on("error", () => {});
    }
    if (!redisClient.isReady) {
        redisConnect ||= redisClient.connect().finally(() => { redisConnect = null; });
        await redisConnect;
    }
    const [count, ttl] = await redisClient.eval(REDIS_INCREMENT, {
        keys: [key],
        arguments: [String(ttlMs)]
    });
    return { count: Number(count), ttl: Number(ttl) };
}

function createRecoveryRateLimit(limit, {
    increment = incrementRedis,
    production = process.env.NODE_ENV === "production",
    now = Date.now,
    scope = "auth-rate",
    identify = req => req.ip || req.socket?.remoteAddress || "unknown"
} = {}) {
    const attempts = new Map();
    let nextCleanup = 0;

    return async (req, res, next) => {
        const instant = now();
        const digest = crypto.createHash("sha256").update(String(identify(req))).digest("hex");
        res.set("Cache-Control", "no-store");

        if (production) {
            try {
                const result = await increment(`saludclick:${scope}:${digest}`, windowMs);
                if (result.count > limit) return reject(res, Math.max(1, Math.ceil(result.ttl / 1000)));
            } catch {
                res.set("Retry-After", "30");
                return res.status(503).json({ ok: false, mensaje: "El servicio de autenticación no está disponible." });
            }
            return next();
        }

        if (instant >= nextCleanup) {
            for (const [ip, entry] of attempts) if (entry.until <= instant) attempts.delete(ip);
            nextCleanup = instant + 60000;
        }
        let entry = attempts.get(digest);
        if (!entry || entry.until <= instant) {
            if (!entry && attempts.size >= maxClients) return reject(res, 60);
            entry = { count: 0, until: instant + windowMs };
            attempts.set(digest, entry);
        }
        if (entry.count >= limit) return reject(res, Math.ceil((entry.until - instant) / 1000));
        entry.count += 1;
        return next();
    };
}

function reject(res, seconds) {
    res.set("Retry-After", String(seconds));
    return res.status(429).json({ ok: false, mensaje: "Demasiados intentos. Inténtalo más tarde." });
}

async function closeRateLimitStore() {
    if (redisConnect) await redisConnect.catch(() => {});
    if (redisClient?.isOpen) await redisClient.quit();
    redisClient = undefined;
    redisConnect = undefined;
}

module.exports = { recoveryRateLimit: createRecoveryRateLimit, createRecoveryRateLimit, closeRateLimitStore };
