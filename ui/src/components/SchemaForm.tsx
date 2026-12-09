import { useEffect, useId, useRef, useState } from 'react';
import {
  fieldsOf, jsonToText, linesToText, parseJsonText, parseLines, parseNumberText, sameValues, withValue,
  type FieldDef, type JsonSchema,
} from '../schemaform';

export interface SchemaFormProps {
  schema: JsonSchema | null;
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  /** Erros que vêm de fora (validação ao gravar, resposta 422), por chave do campo (ou `''` para o formulário todo). */
  errors?: Record<string, string>;
  /** Avisa quando há texto que ainda não é um valor válido (JSON ou número mal escrito); o pai deve impedir a gravação. */
  onValidityChange?: (invalidKeys: string[]) => void;
  disabled?: boolean;
}

/** Formulário gerado a partir de um JSON Schema. Tipos suportados: string, number, integer, boolean, enum, array de strings; o resto cai num editor JSON validado. */
export function SchemaForm({ schema, values, onChange, errors = {}, onValidityChange, disabled }: SchemaFormProps) {
  const fields = fieldsOf(schema);
  const invalid = useRef<Set<string>>(new Set());
  const report = (key: string, bad: boolean) => {
    const had = invalid.current.has(key);
    if (bad === had) return;
    if (bad) invalid.current.add(key); else invalid.current.delete(key);
    onValidityChange?.([...invalid.current]);
  };

  if (schema === null) return <p className="muted">Esta automação não tem configuração.</p>;
  if (fields === null) {
    return (
      <JsonField
        id="cfg-root" label="Configuração (JSON)" description="O schema desta automação não é um objeto simples; edita o JSON diretamente."
        value={values} onValue={(v) => onChange(v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})}
        requireObject error={errors[''] ?? ''} disabled={disabled} onBad={(b) => report('', b)}
      />
    );
  }
  if (fields.length === 0) return <p className="muted">A configuração desta automação não tem campos.</p>;
  return (
    <div className="stack-sm">
      {errors[''] ? <p className="msg msg--error" role="alert">{errors['']}</p> : null}
      {fields.map((f) => (
        <Field key={f.key} f={f} value={values[f.key]} error={errors[f.key] ?? ''} disabled={disabled}
          onValue={(v) => onChange(withValue(values, f.key, v))} onBad={(b) => report(f.key, b)} />
      ))}
    </div>
  );
}

interface FieldProps { f: FieldDef; value: unknown; error: string; disabled: boolean | undefined; onValue: (v: unknown) => void; onBad: (bad: boolean) => void }

function Field({ f, value, error, disabled, onValue, onBad }: FieldProps) {
  const uid = useId();
  const id = `f-${uid}`;
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const describedBy = [f.description ? hintId : '', error ? errId : ''].filter(Boolean).join(' ') || undefined;
  const label = <label htmlFor={id}>{f.label}{f.required ? <span className="req"> (obrigatório)</span> : null}</label>;
  const hint = f.description ? <p id={hintId} className="hint">{f.description}</p> : null;
  const err = error ? <p id={errId} className="field__err" role="alert">{error}</p> : null;
  const aria = { 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy } as const;

  switch (f.kind) {
    case 'string':
      return (
        <div className="field">{label}{hint}
          <input id={id} className="input" type="text" value={typeof value === 'string' ? value : ''} disabled={disabled} {...aria}
            onChange={(e) => onValue(e.target.value === '' && !f.required ? undefined : e.target.value)} />
          {err}
        </div>
      );
    case 'number':
    case 'integer':
      return (
        <NumberField id={id} label={label} hint={hint} err={err} aria={aria} integer={f.kind === 'integer'} value={value} disabled={disabled}
          onValue={onValue} onBad={onBad} />
      );
    case 'boolean':
      return (
        <div className="field field--check">
          <input id={id} type="checkbox" checked={value === true} disabled={disabled} {...aria} onChange={(e) => onValue(e.target.checked)} />
          <label htmlFor={id}>{f.label}{f.required ? <span className="req"> (obrigatório)</span> : null}</label>
          {hint}{err}
        </div>
      );
    case 'enum': {
      const options = (f.schema.enum as (string | number | boolean)[]);
      const idx = options.findIndex((o) => o === value);
      return (
        <div className="field">{label}{hint}
          <select id={id} className="input" value={idx >= 0 ? String(idx) : ''} disabled={disabled} {...aria}
            onChange={(e) => onValue(e.target.value === '' ? undefined : options[Number(e.target.value)])}>
            {idx < 0 ? <option value="">{f.required ? 'Escolhe…' : '(não definido)'}</option> : null}
            {idx >= 0 && !f.required ? <option value="">(não definido)</option> : null}
            {options.map((o, i) => <option key={i} value={String(i)}>{String(o)}</option>)}
          </select>
          {err}
        </div>
      );
    }
    case 'stringArray':
      return (
        <div className="field">{label}
          {hint ?? <p id={hintId} className="hint">Um item por linha.</p>}
          <LinesField id={id} value={value} disabled={disabled} aria={{ ...aria, 'aria-describedby': [hintId, error ? errId : ''].filter(Boolean).join(' ') }}
            onValue={(a) => onValue(a.length === 0 && !f.required ? undefined : a)} />
          {err}
        </div>
      );
    default:
      return (
        <JsonField id={id} label={f.label} required={f.required} description={f.description || `Valor em JSON (${String(f.schema.type ?? 'qualquer tipo')}).`}
          value={value} onValue={onValue} error={error} disabled={disabled} onBad={onBad} />
      );
  }
}

type Aria = { 'aria-invalid'?: boolean | undefined; 'aria-describedby'?: string | undefined };

/** Texto local enquanto se escreve (permite "1." ou "-" sem perder o que foi escrito); só chama onValue com um número válido. */
function NumberField({ id, label, hint, err, aria, integer, value, disabled, onValue, onBad }: {
  id: string; label: React.ReactNode; hint: React.ReactNode; err: React.ReactNode; aria: Aria; integer: boolean; value: unknown;
  disabled: boolean | undefined; onValue: (v: unknown) => void; onBad: (b: boolean) => void;
}) {
  const [text, setText] = useState(typeof value === 'number' ? String(value) : '');
  const [localErr, setLocalErr] = useState('');
  const last = useRef(value);
  useEffect(() => {
    if (!sameValues(value, last.current)) { last.current = value; setText(typeof value === 'number' ? String(value) : ''); setLocalErr(''); onBad(false); }
  }, [value, onBad]);
  return (
    <div className="field">{label}{hint}
      <input id={id} className="input" type="text" inputMode={integer ? 'numeric' : 'decimal'} value={text} disabled={disabled} {...aria}
        onChange={(e) => {
          setText(e.target.value);
          const r = parseNumberText(e.target.value, integer);
          if (r instanceof Error) { setLocalErr(r.message); onBad(true); return; }
          setLocalErr(''); onBad(false); last.current = r; onValue(r);
        }} />
      {localErr ? <p className="field__err" role="alert">{localErr}</p> : null}
      {err}
    </div>
  );
}

function LinesField({ id, value, disabled, aria, onValue }: { id: string; value: unknown; disabled: boolean | undefined; aria: Aria; onValue: (a: string[]) => void }) {
  const [text, setText] = useState(linesToText(value));
  const last = useRef(value);
  useEffect(() => {
    if (!sameValues(value, last.current)) { last.current = value; setText(linesToText(value)); }
  }, [value]);
  return (
    <textarea id={id} className="input input--area" rows={4} value={text} disabled={disabled} {...aria}
      onChange={(e) => { setText(e.target.value); const a = parseLines(e.target.value); last.current = a; onValue(a); }} />
  );
}

/** Editor JSON validado: só envia o valor quando o texto é JSON válido; o erro de sintaxe fica visível. */
function JsonField({ id, label, required, description, value, onValue, error, disabled, onBad, requireObject }: {
  id: string; label: string; required?: boolean; description: string; value: unknown; onValue: (v: unknown) => void;
  error: string; disabled: boolean | undefined; onBad: (b: boolean) => void; requireObject?: boolean;
}) {
  const [text, setText] = useState(jsonToText(value));
  const [syntax, setSyntax] = useState('');
  const last = useRef(value);
  useEffect(() => {
    if (!sameValues(value, last.current)) { last.current = value; setText(jsonToText(value)); setSyntax(''); onBad(false); }
  }, [value, onBad]);
  const shown = syntax || error;
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}{required ? <span className="req"> (obrigatório)</span> : null}</label>
      <p id={hintId} className="hint">{description}</p>
      <textarea id={id} className="input input--area input--code" rows={6} spellCheck={false} value={text} disabled={disabled}
        aria-invalid={shown ? true : undefined} aria-describedby={shown ? `${hintId} ${errId}` : hintId}
        onChange={(e) => {
          setText(e.target.value);
          const r = parseJsonText(e.target.value);
          if (!r.ok) { setSyntax(r.error); onBad(true); return; }
          if (requireObject && (r.value === null || typeof r.value !== 'object' || Array.isArray(r.value))) { setSyntax('Tem de ser um objeto JSON, por exemplo {}.'); onBad(true); return; }
          setSyntax(''); onBad(false); last.current = r.value; onValue(r.value);
        }} />
      {shown ? <p id={errId} className="field__err" role="alert">{shown}</p> : null}
    </div>
  );
}
