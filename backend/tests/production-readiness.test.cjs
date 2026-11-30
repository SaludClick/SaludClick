const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { productionConfigurationErrors } = require("../src/config/production-readiness");

const valid = {
    NODE_ENV: "production",
    JWT_SECRET: "a".repeat(32),
    CORS_ORIGINS: "https://saludclick.example",
    PRIVATE_UPLOADS_DIR: "/var/data/saludclick",
    REDIS_URL: "redis://localhost:6379",
    CLAMSCAN_PATH: "/usr/bin/clamscan",
    CLAMAV_DB_DIR: "/tmp/clamav",
    GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
    RECAPTCHA_SECRET_KEY: "test-recaptcha-secret-value",
    RECAPTCHA_ALLOWED_HOSTNAMES: "saludclick.example",
    SMTP_HOST: "smtp.example.com",
    SMTP_PORT: "465",
    SMTP_SECURE: "true",
    SMTP_USER: "mailer@saludclick.example",
    SMTP_PASSWORD: "test-password",
    MAIL_FROM: "mailer@saludclick.example"
};

test("producción exige secreto robusto, CORS HTTPS explícito y almacenamiento privado absoluto", () => {
    assert.deepEqual(productionConfigurationErrors(valid), []);
    assert.match(productionConfigurationErrors({ ...valid, JWT_SECRET: "short" }).join(" "), /JWT_SECRET/);
    assert.match(productionConfigurationErrors({ ...valid, CORS_ORIGINS: "*" }).join(" "), /CORS_ORIGINS/);
    assert.match(productionConfigurationErrors({ ...valid, CORS_ORIGINS: "http://saludclick.example" }).join(" "), /CORS_ORIGINS/);
    assert.match(productionConfigurationErrors({ ...valid, PRIVATE_UPLOADS_DIR: path.resolve(__dirname, "../../frontend/public/uploads") }).join(" "), /PRIVATE_UPLOADS_DIR/);
    assert.match(productionConfigurationErrors({ ...valid, REDIS_URL: "https://redis.example" }).join(" "), /REDIS_URL/);
    assert.match(productionConfigurationErrors({ ...valid, SMTP_PORT: "70000" }).join(" "), /SMTP_/);
    assert.match(productionConfigurationErrors({ ...valid, GOOGLE_CLIENT_ID: "" }).join(" "), /GOOGLE_CLIENT_ID/);
    assert.match(productionConfigurationErrors({ ...valid, RECAPTCHA_ALLOWED_HOSTNAMES: "https://saludclick.example" }).join(" "), /RECAPTCHA_ALLOWED_HOSTNAMES/);
    assert.deepEqual(productionConfigurationErrors({ NODE_ENV: "development" }), []);
});
