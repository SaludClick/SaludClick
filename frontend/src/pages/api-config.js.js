export function GET() {
    const apiUrl = import.meta.env.PUBLIC_API_URL || "";
    return new Response(`window.SALUDCLICK_API_URL = window.SALUDCLICK_API_URL || ${JSON.stringify(apiUrl)};\n`, {
        headers: { "Content-Type": "application/javascript; charset=utf-8" }
    });
}
