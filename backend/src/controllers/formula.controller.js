const { PublicError, publicMessage } = require("../utils/public-error");
const storage = require("../services/private-object-storage");
const crypto = require("crypto");
const repo = require("../repositories/formula.repository");
const { scanBuffer } = require("../services/private-file-scanner.service");

const ALLOWED = new Set(["application/pdf","image/jpeg","image/png","image/webp"]);
const MAX = 5 * 1024 * 1024;

function coincideFormato(buffer, mime) {
    return (mime === "application/pdf" && buffer.subarray(0,4).toString() === "%PDF") ||
        (mime === "image/png" && buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) ||
        (mime === "image/jpeg" && buffer.subarray(0,3).equals(Buffer.from([255,216,255]))) ||
        (mime === "image/webp" && buffer.subarray(0,4).toString() === "RIFF" && buffer.subarray(8,12).toString() === "WEBP");
}

function parseBase64(input) {
    const match = String(input||"").match(/^data:([^;]+);base64,(.+)$/s);
    if (!match) throw new PublicError("El archivo enviado no tiene un formato válido.");
    const mime = match[1].toLowerCase();
    if (!ALLOWED.has(mime)) throw new PublicError("Solo se permiten PDF, JPG, PNG o WEBP.");
    if (match[2].length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(match[2])) {
        throw new PublicError("El archivo enviado no tiene un formato válido.");
    }
    const buffer = Buffer.from(match[2], "base64");
    if (!buffer.length || buffer.length > MAX) throw new PublicError("La fórmula debe pesar máximo 5 MB.");
    if (!coincideFormato(buffer, mime)) throw new PublicError("El contenido del archivo no coincide con su formato declarado.");
    return { mime, buffer };
}

async function crear(req,res) {
    try {
        const { nombre, descripcion, archivo } = req.body || {};
        if (!nombre || !archivo) return res.status(400).json({ok:false,mensaje:"Nombre y archivo son obligatorios."});
        const {mime,buffer}=parseBase64(archivo);
        if (process.env.NODE_ENV === "production" || process.env.CLAMSCAN_PATH) {
            const ext = mime === "application/pdf" ? ".pdf" : mime === "image/png" ? ".png" : mime === "image/webp" ? ".webp" : ".jpg";
            await scanBuffer(buffer, ext);
        }
        const ext = mime==="application/pdf"?".pdf":mime==="image/png"?".png":mime==="image/webp"?".webp":".jpg";
        const stored = `${crypto.randomUUID()}${ext}`;
        await storage.write(stored,buffer,mime);
        const id=await repo.crear({usuarioId:req.usuario.id,nombreArchivo:stored,nombreOriginal:String(nombre).slice(0,180),tipoMime:mime,tamano:buffer.length,descripcion});
        res.status(201).json({ok:true,mensaje:"Fórmula cargada correctamente.",formula:{id,nombre:String(nombre).slice(0,180),estado:"PENDIENTE"}});
    } catch(e) { res.status(e.status || 400).json({ok:false,mensaje:publicMessage(e,"No se pudo cargar la fórmula.")}); }
}
async function listar(req,res){ try{res.json({ok:true,formulas:await repo.listarUsuario(req.usuario.id),adjuntarASolicitud:require('../config/farmacia-solicitudes').habilitadas()});}catch(e){res.status(500).json({ok:false,mensaje:"No se pudieron cargar tus fórmulas."});}}
async function ver(req,res){
    const noDisponible = () => res.status(404).json({ok:false,mensaje:"El documento original no está disponible."});
    try{
        const id=Number(req.params.id); if(!Number.isSafeInteger(id)||id<1||id>2147483647)return res.status(400).json({ok:false,mensaje:"Fórmula inválida."});
        const f=await repo.buscarPropia(req.usuario.id,id); if(!f)return res.status(404).json({ok:false,mensaje:"Fórmula no encontrada."});
        if (!ALLOWED.has(f.tipo_mime) || !/^[a-z0-9][a-z0-9._-]*$/i.test(f.nombre_archivo)) {
            return noDisponible();
        }
        // El GET privado confirma la existencia en la misma operación que lee los bytes.
        const file = storage.remote() ? f.nombre_archivo : await storage.locate(f.nombre_archivo);
        if (!file) return noDisponible();
        const bytes = await storage.read(file);
        if (bytes.length > MAX || !coincideFormato(bytes, f.tipo_mime)) {
            return res.status(422).json({ok:false,mensaje:"El archivo original está dañado o su formato no coincide."});
        }
        res.attachment(f.nombre_original);
        if (req.query.descarga !== '1') {
            res.set("Content-Disposition", res.get("Content-Disposition").replace(/^attachment/, "inline"));
        }
        res.type(f.tipo_mime);
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
        res.setHeader("Cache-Control", "no-store");
        return res.send(bytes);
    }catch(e){
        if (e.code === 'ENOENT' || e.status === 404) return noDisponible();
        return res.status(503).json({ok:false,mensaje:"No se pudo consultar el almacenamiento de fórmulas. Inténtalo nuevamente."});
    }
}
async function adminList(req,res){try{res.json({ok:true,formulas:await repo.listarAdmin()});}catch(e){res.status(500).json({ok:false,mensaje:"No se pudieron cargar las fórmulas."});}}
async function adminEstado(req,res){try{const estado=String(req.body.estado||"");if(!["PENDIENTE","VALIDADA","RECHAZADA"].includes(estado))throw new PublicError("Estado inválido.");await repo.actualizarEstado(Number(req.params.id),estado);res.json({ok:true,mensaje:"Estado actualizado."});}catch(e){res.status(400).json({ok:false,mensaje:publicMessage(e,"No se pudo actualizar la fórmula.")});}}
module.exports={crear,listar,ver,adminList,adminEstado};
