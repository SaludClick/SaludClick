const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createRecoveryRateLimit } = require("../src/middlewares/recovery-rate-limit.middleware");

function response() {
    return {
        headers: {}, statusCode: 200, body: undefined,
        set(name, value) { this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
}

test("rate limit de desarrollo mantiene la ventana y rechaza el exceso", async () => {
    const middleware = createRecoveryRateLimit(1, { production: false });
    const req = { ip: "192.0.2.1" };
    let calls = 0;
    const first = response();
    await middleware(req, first, () => { calls += 1; });
    const second = response();
    await middleware(req, second, () => { calls += 1; });
    assert.equal(calls, 1);
    assert.equal(second.statusCode, 429);
    assert.equal(second.headers["Cache-Control"], "no-store");
});

test("rate limit de producción delega el contador a Redis con IP hasheada", async () => {
    let key;
    const middleware = createRecoveryRateLimit(2, { production: true, increment: async (redisKey) => {
        key = redisKey;
        return { count: 3, ttl: 1200 };
    }});
    const res = response();
    await middleware({ ip: "192.0.2.4" }, res, () => assert.fail("no debe permitir intentos excedidos"));
    assert.match(key, /^saludclick:auth-rate:[a-f0-9]{64}$/);
    assert.equal(key.includes("192.0.2.4"), false);
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["Retry-After"], "2");
});

test("rate limit de producción falla cerrado cuando Redis no responde", async () => {
    const middleware = createRecoveryRateLimit(2, { production: true, increment: async () => { throw new Error("offline"); } });
    const res = response();
    await middleware({ ip: "192.0.2.4" }, res, () => assert.fail("no debe omitir el control"));
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["Retry-After"], "30");
});
