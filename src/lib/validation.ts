/**
 * Reglas de negocio y validaciones estrictas
 */

// Regex para prohibir estrictamente caracteres numéricos en nombres y apellidos
// Solo permite letras castellanas/latinas con acentos, diéresis, espacios, apóstrofes y guiones
export const NAME_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s'\-]+$/;

export function validateNoNumbersInName(value: string, fieldName: string): { valid: boolean; error?: string } {
  if (!value || typeof value !== 'string' || value.trim().length === 0) {
    return { valid: false, error: `El campo ${fieldName} es obligatorio.` };
  }

  const trimmed = value.trim();

  // Validación estricta: prohibir dígitos numéricos
  if (/\d/.test(trimmed)) {
    return {
      valid: false,
      error: `El campo ${fieldName} contiene números. Está estrictamente prohibido usar caracteres numéricos en nombres o apellidos.`,
    };
  }

  // Validación de caracteres válidos
  if (!NAME_REGEX.test(trimmed)) {
    return {
      valid: false,
      error: `El campo ${fieldName} contiene símbolos no permitidos. Solo se admiten letras, espacios y guiones.`,
    };
  }

  if (trimmed.length < 2) {
    return {
      valid: false,
      error: `El campo ${fieldName} debe tener al menos 2 caracteres.`,
    };
  }

  return { valid: true };
}

export function assertNoNumbersInName(value: string, fieldName: string): void {
  const result = validateNoNumbersInName(value, fieldName);
  if (!result.valid) {
    throw new Error(result.error);
  }
}

export function isValidCedula(cedula: string): boolean {
  if (!cedula || typeof cedula !== 'string') return false;
  const digits = cedula.replace(/\D/g, '');
  return digits.length >= 6 && digits.length <= 9;
}

export const MAX_PHONE_DIGITS = 11;
export const PHONE_ALLOWED_CHARS_REGEX = /^[0-9\s+\-().]+$/;

export function extractPhoneDigits(value: string): string {
  return String(value || '').replace(/\D+/g, '');
}

/**
 * Filtra la entrada del teléfono a solo dígitos numéricos y la limita a máximo 11 dígitos.
 * Indica si se superó el límite de 11 dígitos o si se ingresaron caracteres no válidos.
 */
export function sanitizePhoneDigitsInput(rawValue: string): {
  value: string;
  truncated: boolean;
  hadInvalidChars: boolean;
} {
  const raw = String(rawValue || '');
  const hadInvalidChars = /[^0-9\s+\-().]/.test(raw);
  const digits = raw.replace(/\D+/g, '');
  const truncated = digits.length > MAX_PHONE_DIGITS;
  return {
    value: digits.slice(0, MAX_PHONE_DIGITS),
    truncated,
    hadInvalidChars,
  };
}

export function validatePhoneMax11Digits(value: string): { valid: boolean; error?: string } {
  const trimmed = String(value || '').trim();
  if (!trimmed) {
    return { valid: true };
  }
  if (!PHONE_ALLOWED_CHARS_REGEX.test(trimmed)) {
    return {
      valid: false,
      error:
        'El teléfono solo puede contener dígitos y separadores válidos (+, -, espacios, paréntesis o puntos).',
    };
  }
  const digits = extractPhoneDigits(trimmed);
  if (digits.length === 0) {
    return {
      valid: false,
      error: 'Ingrese un número de teléfono válido (máximo 11 dígitos).',
    };
  }
  if (digits.length > MAX_PHONE_DIGITS) {
    return {
      valid: false,
      error: 'El número de teléfono debe tener máximo 11 dígitos.',
    };
  }
  return { valid: true };
}

