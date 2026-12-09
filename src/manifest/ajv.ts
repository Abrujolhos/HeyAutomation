import { Ajv } from 'ajv';
import addFormatsModule from 'ajv-formats';

// ajv-formats é CJS: em ESM o `default` real vem embrulhado
type AddFormats = (ajv: Ajv) => Ajv;
const mod: unknown = addFormatsModule;
const addFormats = (typeof mod === 'function' ? mod : (mod as { default: unknown }).default) as AddFormats;

/** Ajv com os formatos standard (email, uri, date-time, ...) para validar config_schema e valores. */
export function createAjv(): Ajv {
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv;
}
