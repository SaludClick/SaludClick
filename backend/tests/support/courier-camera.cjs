function simulateCamera() {
    navigator.mediaDevices.getUserMedia = async ({ video, audio }) => {
        if (window.cameraDenied) throw new DOMException("Prueba", "NotAllowedError");
        if (window.cameraError) throw new DOMException("Prueba", window.cameraError);
        if (audio !== false) throw Error("La cámara no debe solicitar micrófono");
        if (video === true) {
            if (!window.cameraFallback) throw Error("Se esperaba una preferencia de cámara");
            window.cameraFallbackUsed = true;
        } else {
            if (video.facingMode.ideal !== "environment") throw Error("Preferencia de cámara inválida");
            if (window.cameraFallback) throw new DOMException("Prueba", "OverconstrainedError");
        }
        const canvas = document.createElement("canvas");
        canvas.width = window.cameraPortrait ? 240 : 320;
        canvas.height = window.cameraPortrait ? 320 : 240;
        const context = canvas.getContext("2d");
        const stream = canvas.captureStream(15);
        (window.cameraTracks ||= []).push(...stream.getTracks());
        context.fillStyle = "#157041";
        context.fillRect(0, 0, 320, 240);
        return stream;
    };
}

module.exports = { cameraScript: "(" + simulateCamera.toString() + ")();" };
