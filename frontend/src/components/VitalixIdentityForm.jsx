import { useRef, useState } from 'react';
import { newMessageKey } from '../../public/js/administrative-transport.js';

export default function VitalixIdentityForm({ send, cancel, disabled, open, start, renderComposer, sendMessage, attachDisabled }) {
  const [file, setFile] = useState(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const picker = useRef(null);
  const busy = useRef(false);
  const key = useRef(null);

  function selectFile(event) {
    const selected = event.target.files[0];
    event.target.value = '';
    if (!selected) return;
    if (!/\.pdf$/i.test(selected.name) || selected.name.length > 120 || !selected.size || selected.size > 5 * 1024 * 1024) {
      setError('Selecciona un PDF de hasta 5 MB.');
      return;
    }
    setFile(selected);
    key.current = null;
    setError('');
    if (!open) start();
  }

  function reset() {
    setFile(null);
    setError('');
    key.current = null;
    cancel();
  }

  async function submit(event) {
    event.preventDefault();
    if (!open) { sendMessage(); return; }
    if (busy.current || disabled || !file) return;
    busy.current = true;
    setSending(true);
    setError('');
    try {
      const contenido = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('No se pudo leer el PDF.'));
        reader.readAsDataURL(file);
      });
      key.current ||= newMessageKey();
      await send({ documento: { nombre: file.name, contenido } }, key.current);
      reset();
    } catch (e) {
      setError(e.message);
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  const clip = <button type="button" aria-label={open && file ? 'Reemplazar PDF' : 'Adjuntar PDF'}
    title="PDF de hasta 5 MB" disabled={attachDisabled || sending} onClick={() => picker.current.click()}>
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 11.5 11 20a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a1.5 1.5 0 0 1-2-2l8-8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </button>;

  return <form className="vitalix-public-composer" onSubmit={submit}>
    {open ? <>
      <p className="vitalix-note" role="status">{file ? file.name : 'Adjunta el PDF solicitado. Máximo 5 MB.'}</p>
      <div className="vitalix-identity-actions">
        {clip}
        <button type="submit" className="vitalix-action" disabled={!file || sending || disabled}>{sending ? 'Enviando…' : 'Enviar PDF'}</button>
        <button type="button" className="vitalix-clear" disabled={sending} onClick={reset}>Cancelar</button>
      </div>
    </> : renderComposer(clip, sending)}
    {error && <p className="vitalix-note" role="alert">{error}</p>}
    <input hidden ref={picker} type="file" accept=".pdf,application/pdf" onChange={selectFile} />
  </form>;
}
