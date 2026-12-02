const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const { productionConfigurationErrors, verifyPrivateStorage } = require("./src/config/production-readiness");
const configurationErrors = productionConfigurationErrors();
if (configurationErrors.length) {
    console.error("Configuración de producción incompleta:");
    for (const error of configurationErrors) console.error(`- ${error}`);
    process.exit(1);
}
const pool = require("./src/config/database");
const prisma = require("./src/config/prisma");
const app = require("./src/app");
const http = require("node:http");
const { Server } = require("socket.io");
if (process.env.RENDER === "true") {
    const sharp = require("sharp");
    sharp.cache(false);
    sharp.concurrency(1);
}
const { attachChatSocket } = require("./src/sockets/chat.socket");
const { getAllowedOrigins } = require("./src/config/cors");

const PORT = process.env.PORT || 3000;
const httpServer = http.createServer(app);
const allowedOrigins = getAllowedOrigins();
const originAllowed = origin => !origin || allowedOrigins.has(origin);
const io = new Server(httpServer, {
    cors: { origin(origin, callback) { callback(null, originAllowed(origin)); }, methods: ["GET", "POST"] },
    allowRequest(req, callback) { callback(null, originAllowed(req.headers.origin)); }
});

const authority = require("./src/services/session-authority").createSessionAuthority(pool.query.bind(pool));
app.set("sessionAuthority", authority);
authority.socket(io.of("/"));
authority.socket(io.of("/administrativo"), { visitors: true });
authority.socket(io.of("/farmacia-notificaciones"));

attachChatSocket(io);
require('./src/sockets/administrative.socket').attachAdministrativeSocket(io,app);
require('./src/sockets/farmacia-notificaciones.socket').attachFarmaciaNotifications(io, app);

async function startServer() {
    let dependency = "almacenamiento privado";
    try {
        await verifyPrivateStorage();
        dependency = "PostgreSQL";
        await pool.query("SELECT 1");
        console.log("✅ Conexión a PostgreSQL exitosa");
        await prisma.$connect();
        console.log("✅ Conexión de Prisma a PostgreSQL exitosa");

        httpServer.listen(PORT, () => {
            console.log(
                `🚀 Servidor ejecutándose en http://localhost:${PORT}`
            );
        });
    } catch (error) {
        console.error(`No se pudo iniciar el backend. Dependencia: ${dependency}.`);
        console.error(`${error.name}${error.code ? ` (${error.code})` : ""}`);

        process.exitCode = 1;
    }
}

startServer();

async function shutdown() {
    httpServer.close();
    await require("./src/middlewares/recovery-rate-limit.middleware").closeRateLimitStore().catch(() => {});
    await require("./src/config/eps-prisma").cerrarConexionEPS();
    await pool.end();
    await prisma.$disconnect();
    process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

module.exports = { httpServer, io };
