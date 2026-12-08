const { Router } = require("express");
const { validarJWT } = require("../middlewares/auth.middleware");
const { createDispensacion } = require("../services/dispensacion.service");
const { id, text } = require("../validators/administrative.validator");
const { recoveryRateLimit } = require("../middlewares/recovery-rate-limit.middleware");

function createRouter({
    service,
    enabled = () => process.env.DISPENSACION_ETAPAS_ENABLED === "true"
} = {}) {
    const router = Router();
    const operations = () => service ??= createDispensacion(require("../config/database"));
    router.use((req, res, next) => {
        res.set("Cache-Control", "no-store");
        if (!enabled()) return res.status(404).json({ ok: false, mensaje: "Dispensación por etapas no habilitada." });
        return next();
    }, validarJWT);
    const handle = (action, respond = (res, datos) => res.json({ ok: true, datos })) => async (req, res) => {
        try {
            const datos = await action(req, operations());
            return respond(res, datos);
        } catch (error) {
            if (error.public || (error.codigo && [403,404,409,503].includes(error.status))) {
                return res.status(error.status).json({ ok: false, mensaje: error.message });
            }
            if (["23505", "23514", "40001", "40P01"].includes(error.code)) {
                return res.status(409).json({ ok: false, mensaje: "La operación entró en conflicto. Consulta su estado e inténtalo de nuevo." });
            }
            console.error("Error en dispensación.", error.code || error.name);
            return res.status(503).json({ ok: false, mensaje: "No fue posible completar la operación." });
        }
    };
    router.put("/instituciones/:ips", handle((req, svc) =>
        svc.configurarIps(req.usuario, text(req.params.ips, "IPS", 80), req.body)));
    router.put("/instituciones/:ips/personal/:usuario", handle((req, svc) =>
        svc.habilitarIps(req.usuario, text(req.params.ips, "IPS", 80), id(req.params.usuario), req.body)));
    router.put("/farmacia/personal/:usuario", handle((req, svc) =>
        svc.habilitarFarmacia(req.usuario, id(req.params.usuario), req.body)));
    router.get("/farmacia/domiciliarios", handle((req, svc) => svc.domiciliariosFarmacia(req.usuario)));
    router.get("/mis-visitas", handle((req, svc) => svc.misVisitas(req.usuario, req.query.resumen === "1", req.query)));
    const soloDomiciliario = (req, res, next) => (req.usuario.rol_id ?? req.usuario.rol) === 5
        ? next() : res.status(403).json({ ok: false, mensaje: "Operación no autorizada." });
    const limitar = (limit, scope) => recoveryRateLimit(limit, { scope, identify: req => req.usuario.id });
    router.get("/mi-perfil", soloDomiciliario, handle((req, svc) => svc.perfilDomiciliario.consultar(req.usuario)));
    router.put("/mi-perfil", soloDomiciliario, handle((req, svc) => svc.perfilDomiciliario.actualizar(req.usuario, req.body)));
    router.post("/mi-perfil/correo", soloDomiciliario, limitar(5, "domiciliario-correo"),
        handle((req, svc) => svc.perfilDomiciliario.solicitarCorreo(req.usuario, req.body)));
    router.post("/mi-perfil/correo/confirmar", soloDomiciliario, limitar(5, "domiciliario-correo-confirmar"),
        handle((req, svc) => svc.perfilDomiciliario.confirmarCorreo(req.usuario, req.body)));
    router.post("/mi-perfil/password", soloDomiciliario, limitar(5, "domiciliario-password"),
        handle((req, svc) => svc.perfilDomiciliario.cambiarPassword(req.usuario, req.body)));
    router.post("/solicitudes/:id/captura", handle((req, svc) =>
        svc.iniciarCaptura(req.usuario, id(req.params.id), req.body)));
    router.get("/autorizaciones", handle((req, svc) => svc.autorizacionesIps(req.usuario,req.query)));
    const responderEtapa = async (req, operation) => {
        const {destinatarios,...result}=await operation;
        if(destinatarios?.length){
            Promise.resolve().then(()=>req.app.get("farmaciaNotificationEvents")?.(destinatarios)).catch(()=>{});
        }
        return result;
    };
    router.post("/autorizaciones", handle((req, svc) => responderEtapa(req,
        svc.emitirAutorizacion(req.usuario,req.get("Idempotency-Key"),req.body))));
    router.get("/autorizaciones/pendientes", handle((req,svc)=>svc.autorizacionesPendientes(req.usuario,req.query)));
    router.get("/autorizaciones/pendientes/:id", handle((req,svc)=>svc.autorizacionesPendientes(req.usuario,{},req.params.id),
        (res,file)=>res.attachment(file.nombre).type("application/pdf").set("X-Content-Type-Options","nosniff")
            .set("Content-Security-Policy","default-src 'none'; sandbox").send(Buffer.from(file.contenido))));
    router.get("/comprobantes",handle((req,svc)=>svc.comprobantesIps(req.usuario,req.query)));
    router.get("/entregas",handle((req,svc)=>svc.historialEntregas(req.usuario,req.query)));
    router.post("/evidencias-sin-pedido",handle((req,svc)=>svc.enviarEvidenciaSinPedido(req.usuario,req.get("Idempotency-Key"),req.body)));
    router.get("/evidencias-sin-pedido",handle((req,svc)=>svc.evidenciasSinPedido(req.usuario,req.query)));
    router.post("/solicitudes/:id/adjuntos", handle((req, svc) =>
        svc.adjuntarVisita(req.usuario, id(req.params.id), req.body)));
    router.get("/solicitudes/:id/adjuntos", handle((req, svc) => req.query.tipo==="comprobante"
        ?svc.comprobantesPedido(req.usuario,id(req.params.id))
        :svc.adjuntosPaciente(req.usuario, id(req.params.id))));
    const descargarComprobante=handle((req,svc)=>svc.comprobantesPedido(req.usuario,id(req.params.id),req.params.archivo),
        (res,file)=>{
            res.attachment(file.nombre);
            if(res.req.query.descarga!=="1")res.set("Content-Disposition",res.get("Content-Disposition").replace(/^attachment/,"inline"));
            res.type(file.tipo_mime || "application/pdf").set("X-Content-Type-Options","nosniff")
                .set("Content-Security-Policy","default-src 'none'; sandbox").send(Buffer.from(file.contenido));
        });
    const descargarEvidenciaSinPedido=handle((req,svc)=>svc.descargarEvidenciaSinPedido(req.usuario,req.params.id),
        (res,file)=>{
            res.attachment(file.nombre);
            if(res.req.query.descarga!=="1")res.set("Content-Disposition",res.get("Content-Disposition").replace(/^attachment/,"inline"));
            res.type(file.tipo_mime).set("X-Content-Type-Options","nosniff")
                .set("Content-Security-Policy","default-src 'none'; sandbox").send(Buffer.from(file.contenido));
        });
    router.get("/evidencias-sin-pedido/:id",descargarEvidenciaSinPedido);
    const descargarAdjunto=handle((req, svc) => svc.adjuntosPaciente(req.usuario, id(req.params.id), req.params.archivo),
        (res, contenido) => res.attachment("documento-visita.pdf").type("application/octet-stream").send(contenido));
    router.get("/solicitudes/:id/adjuntos/:archivo",(req,res,next)=>
        (req.query.tipo==="comprobante"?descargarComprobante:descargarAdjunto)(req,res,next));
    router.get("/solicitudes/:id", handle((req, svc) => svc.consultar(req.usuario, id(req.params.id))));
    router.get("/solicitudes/:id/documentos", (req,res,next) => ["autorizacion","formula"].includes(req.query.tipo)
        ? handle((r,svc)=>r.query.entrega||r.query.tipo==="formula"
            ?svc.documentoHistorial(r.usuario,id(r.params.id),r.query.entrega,r.query.tipo,r.query.formula,r.query.descarga==="1")
            :svc.autorizacionPdf(r.usuario,id(r.params.id)),(response,file)=>{
            response.attachment(file.nombre);
            if(req.query.descarga!=="1")response.set("Content-Disposition",response.get("Content-Disposition").replace(/^attachment/,"inline"));
            response.type("application/pdf").set("Content-Security-Policy","default-src 'none'; sandbox").send(Buffer.from(file.contenido));
        })(req,res,next)
        : handle((r,svc)=>svc.documentos(r.usuario,id(r.params.id),false))(req,res,next));
    router.get("/solicitudes/:id/constancias", handle((req, svc) => svc.documentos(req.usuario, id(req.params.id), true)));
    router.post("/solicitudes/:id/etapas/:accion", handle((req, svc) => responderEtapa(req,
        svc.procesar(req.usuario,id(req.params.id),req.params.accion,req.get("Idempotency-Key"),req.body))));
    return router;
}

module.exports = { createRouter };
