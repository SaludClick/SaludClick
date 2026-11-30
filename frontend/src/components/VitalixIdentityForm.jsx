import { useRef, useState } from 'react';
import { newMessageKey } from '../../public/js/administrative-transport.js';

const roles = ['PACIENTE', 'FARMACIA', 'IPS', 'DOMICILIARIO'];
const documents = ['CC', 'CE', 'TI', 'RC', 'PA', 'PEP', 'PPT', 'NUIP', 'MS', 'AS', 'CD', 'SC', 'CN'];
const steps = [
  ['nombre', '¿Cuál es tu nombre?', value => value.length <= 100],
  ['apellido', '¿Cuál es tu apellido?', value => value.length <= 100],
  ['correo', '¿Cuál es tu correo electrónico?', value => value.length <= 150 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)],
  ['tipo_alta', 'Escribe el tipo de cuenta: Paciente, Farmacia, IPS o Domiciliario.', value => roles.includes(value)],
  ['tipo_documento', 'Escribe el tipo de documento (' + documents.join(', ') + ').', value => documents.includes(value)],
  ['cedula', 'Escribe tu número de documento.', value => /^[A-Za-z0-9-]{1,30}$/.test(value)],
];

export default function VitalixIdentityForm({ send, cancel, disabled, open, start, renderComposer, sendMessage, attachDisabled }) {
  const [file, setFile] = useState(null);
  const [answer, setAnswer] = useState('');
  const [step, setStep] = useState(-1);
  const [answers, setAnswers] = useState({});
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const picker = useRef(null);
  const busy = useRef(false);
  const attempt = useRef(null);

  function selectFile(event) {
    const selected = event.target.files[0];
    event.target.value = '';
    if (!selected) return;
    if (!/\.pdf$/i.test(selected.name) || selected.name.length > 120 || !selected.size || selected.size > 5 * 1024 * 1024) {
      setError('Selecciona un PDF de hasta 5 MB.');
      return;
    }
    setFile(selected);
    attempt.current = null;
    setError('');
    if (!open) start();
  }

  function reset() {
    setFile(null);
    setStep(-1);
    setAnswers({});
    setError('');
    attempt.current = null;
    setAnswer('');
    cancel();
  }

  async function submit(event) {
    event.preventDefault();
    if (!open) { sendMessage(); return; }
    if (busy.current || disabled || !file) return;
    if (step === -1) {
      setAnswer('');
      setStep(0);
      return;
    }
    const [field, , validate] = steps[step];
    const typed = answer.trim();
    const value = field === 'tipo_alta' || field === 'tipo_documento' ? typed.toUpperCase() : typed;
    if (!value || !validate(value)) {
      setError('Revisa la respuesta e inténtalo de nuevo.');
      return;
    }
    const datos = { ...answers, [field]: value };
    setError('');
    if (field !== 'cedula' && !(field === 'tipo_alta' && value !== 'PACIENTE')) {
      setAnswers(datos);
      setStep(step + 1);
      setAnswer('');
      return;
    }
    busy.current = true;
    setSending(true);
    try {
      const contenido = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('No se pudo leer el PDF.'));
        reader.readAsDataURL(file);
      });
      if (attempt.current?.value !== value) attempt.current = { value, key: newMessageKey() };
      await send({ datos, documento: { nombre: file.name, contenido } }, attempt.current.key);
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
    {open && <>
      <p className="vitalix-note" role="status">{step >= 0 ? steps[step][1] : file ? 'Pulsa enviar para iniciar la solicitud de activación.' : 'Adjunta tu documento de identidad en PDF de hasta 5 MB.'}</p>
      <div className="vitalix-identity-actions">
        {file && <span aria-live="polite">{file.name}</span>}
        {file && <button type="button" className="vitalix-clear" disabled={sending || disabled} onClick={() => { setFile(null); attempt.current = null; setError(''); }}>Quitar PDF</button>}
        <button type="button" className="vitalix-clear" disabled={sending || disabled} onClick={reset}>Cancelar</button>
      </div>
    </>}
    {error && <p className="vitalix-note" role="alert">{error}</p>}
    {renderComposer(clip, sending, open ? {value: answer, change: setAnswer, canSubmit: Boolean(file && (step === -1 || answer.trim()))} : null)}
    <input hidden ref={picker} type="file" accept=".pdf,application/pdf" onChange={selectFile} />
  </form>;
}
