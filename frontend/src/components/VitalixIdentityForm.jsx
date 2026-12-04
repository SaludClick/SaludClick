import { useEffect, useRef, useState } from 'react';
import { newMessageKey } from '../../public/js/administrative-transport.js';

const roles = ['PACIENTE', 'FARMACIA', 'IPS', 'DOMICILIARIO'];
const documents = ['CC', 'CE', 'TI', 'RC', 'PA', 'PEP', 'PPT', 'NUIP', 'MS', 'AS', 'CD', 'SC', 'CN'];
const emptyData = { nombre: '', apellido: '', correo: '', tipo_alta: '', tipo_documento: '', cedula: '' };

function validData(data) {
  const nombre = data.nombre.trim(), apellido = data.apellido.trim(), correo = data.correo.trim();
  if (!nombre || nombre.length > 100 || !apellido || apellido.length > 100 ||
      !correo || correo.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo) ||
      !roles.includes(data.tipo_alta)) return false;
  return data.tipo_alta !== 'PACIENTE' ||
    (documents.includes(data.tipo_documento) && /^[A-Za-z0-9-]{1,30}$/.test(data.cedula.trim()));
}

export default function VitalixIdentityForm({ send, cancel, disabled, open, start, renderComposer, sendMessage, attachDisabled }) {
  const [file, setFile] = useState(null);
  const [data, setData] = useState(emptyData);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const picker = useRef(null);
  const busy = useRef(false);
  const attempt = useRef(null);
  const lastTrigger = useRef(null);

  async function sendPdf(selectedFile, details, signature) {
    if (busy.current || disabled || !selectedFile || !validData(details)) return;
    busy.current = true;
    setSending(true);
    setError('');
    try {
      const contenido = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('No se pudo leer el PDF.'));
        reader.readAsDataURL(selectedFile);
      });
      if (attempt.current?.signature !== signature) attempt.current = { signature, key: newMessageKey() };
      await send({ datos: {
        nombre: details.nombre.trim(), apellido: details.apellido.trim(), correo: details.correo.trim(),
        tipo_alta: details.tipo_alta,
        ...(details.tipo_alta === 'PACIENTE' ? {
          tipo_documento: details.tipo_documento, cedula: details.cedula.trim()
        } : {})
      }, documento: { nombre: selectedFile.name, contenido } }, attempt.current.key);
      setFile(null);
      setData(emptyData);
      setError('');
      attempt.current = null;
      lastTrigger.current = null;
      cancel();
    } catch (e) {
      setError(e.message);
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  function fileSignature(selectedFile, details) {
    return JSON.stringify([selectedFile.name, selectedFile.size, selectedFile.lastModified, details]);
  }

  useEffect(() => {
    if (!open || !file || !validData(data) || disabled || sending) return;
    const signature = fileSignature(file, data);
    if (lastTrigger.current === signature) return;
    lastTrigger.current = signature;
    void sendPdf(file, data, signature);
  }, [open, file, data, disabled, sending]);

  function selectFile(event) {
    const selected = event.target.files[0];
    event.target.value = '';
    if (!selected) return;
    if (!/\.pdf$/i.test(selected.name) || selected.name.length > 120 || !selected.size || selected.size > 5 * 1024 * 1024) {
      setError('Selecciona un PDF de hasta 5 MB.');
      return;
    }
    setFile(selected);
    lastTrigger.current = null;
    attempt.current = null;
    setError('');
    if (!open) start();
  }

  function update(field, value) {
    setData(previous => ({ ...previous, [field]: value }));
    attempt.current = null;
    lastTrigger.current = null;
  }

  function reset() {
    setFile(null);
    setData(emptyData);
    setError('');
    attempt.current = null;
    lastTrigger.current = null;
    cancel();
  }

  function submit(event) {
    event.preventDefault();
    if (!open) sendMessage();
  }

  const clip = <button type="button" aria-label={open && file ? 'Reemplazar PDF' : 'Adjuntar PDF'}
    title="PDF de hasta 5 MB" disabled={attachDisabled || sending} onClick={() => picker.current.click()}>
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 11.5 11 20a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a1.5 1.5 0 0 1-2-2l8-8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </button>;
  const fieldStyle = { boxSizing: 'border-box', width: '100%', padding: '9px 11px', border: '1px solid #9dcbb5', borderRadius: 8, font: 'inherit' };

  return <form className="vitalix-public-composer" onSubmit={submit}>
    {open && <>
      <p className="vitalix-note" role="status">
        {file ? `Documento seleccionado: ${file.name}. ${validData(data) ? 'Enviando solicitud…' : 'Completa los datos obligatorios para enviarlo automáticamente.'}`
          : 'Completa los datos de la solicitud y adjunta un PDF de hasta 5 MB. Se enviará automáticamente.'}
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, marginBottom: 8 }}>
        <label>Nombre<input autoComplete="given-name" maxLength={100} value={data.nombre} disabled={sending} onChange={e => update('nombre', e.target.value)} style={fieldStyle} /></label>
        <label>Apellido<input autoComplete="family-name" maxLength={100} value={data.apellido} disabled={sending} onChange={e => update('apellido', e.target.value)} style={fieldStyle} /></label>
        <label>Correo electrónico<input type="email" autoComplete="email" maxLength={150} value={data.correo} disabled={sending} onChange={e => update('correo', e.target.value)} style={fieldStyle} /></label>
        <label>Tipo de cuenta<select value={data.tipo_alta} disabled={sending} onChange={e => update('tipo_alta', e.target.value)} style={fieldStyle}>
          <option value="">Selecciona</option>{roles.map(role => <option key={role} value={role}>{role === 'PACIENTE' ? 'Paciente' : role[0] + role.slice(1).toLowerCase()}</option>)}
        </select></label>
        {data.tipo_alta === 'PACIENTE' && <>
          <label>Tipo de documento<select value={data.tipo_documento} disabled={sending} onChange={e => update('tipo_documento', e.target.value)} style={fieldStyle}>
            <option value="">Selecciona</option>{documents.map(document => <option key={document} value={document}>{document}</option>)}
          </select></label>
          <label>Número de documento<input autoComplete="off" maxLength={30} value={data.cedula} disabled={sending} onChange={e => update('cedula', e.target.value)} style={fieldStyle} /></label>
        </>}
      </div>
      <div className="vitalix-identity-actions">
        {file && <span aria-live="polite">{file.name}</span>}
        {file && <button type="button" className="vitalix-clear" disabled={sending || disabled} onClick={() => { setFile(null); attempt.current = null; lastTrigger.current = null; setError(''); }}>Cambiar PDF</button>}
        <button type="button" className="vitalix-clear" disabled={sending || disabled} onClick={reset}>Cancelar</button>
      </div>
    </>}
    {error && <p className="vitalix-note" role="alert">{error}</p>}
    {renderComposer(clip, sending, open ? { value: '', change: () => {}, canSubmit: false } : null)}
    <input hidden ref={picker} type="file" accept=".pdf,application/pdf" onChange={selectFile} />
  </form>;
}
