import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { initializeApp, getApps, cert, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

const FIRESTORE_APP_NAME = 'eduasist-persistence';
const DEFAULT_COLLECTION_NAME = 'eduasist_db';
const DEFAULT_DOCUMENT_ID = 'state';
const SINGLE_DOC_SAFE_BYTE_LIMIT = 750_000;
const CHUNK_CHAR_SIZE = 650_000;
const FIRESTORE_OP_TIMEOUT_MS = 12_000;

let cachedFirestore: Firestore | null = null;
let cachedSignature: string | null = null;
let cachedResolvedConfig: FirestoreEnvConfig | null = null;
let lastKnownChunkCount = 0;

export interface FirebaseEnvChecklist {
  hasProjectId: boolean;
  hasClientEmail: boolean;
  hasPrivateKey: boolean;
  hasValidPrivateKey: boolean;
  hasExplicitDatabaseId: boolean;
  projectIdPreview: string | null;
  databaseId: string;
}

export interface FirestoreEnvConfig {
  configured: boolean;
  projectId: string;
  clientEmail: string;
  privateKey: string;
  databaseId: string;
  collectionName: string;
  documentId: string;
  envChecklist: FirebaseEnvChecklist;
}

export interface FirestoreReadResult {
  exists: boolean;
  state: Record<string, unknown> | null;
  byteSize: number;
  updatedAt: string | null;
}

export interface FirestoreWriteResult {
  byteSize: number;
  storedByteSize: number;
  chunked: boolean;
  chunkCount: number;
  updatedAt: string;
}

interface ParsedServiceAccountKey {
  privateKey: string;
  extractedProjectId?: string;
  extractedClientEmail?: string;
  parseError?: string;
}

function stripOuterQuotes(value: string): string {
  let out = value.trim();
  while (
    (out.startsWith('"') && out.endsWith('"') && out.length >= 2) ||
    (out.startsWith("'") && out.endsWith("'") && out.length >= 2) ||
    (out.startsWith('`') && out.endsWith('`') && out.length >= 2)
  ) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

function unescapeLiteralNewlines(value: string): string {
  return value
    .replace(/\\+r\\+n/gi, '\n')
    .replace(/\\+n/g, '\n')
    .replace(/\\+r/g, '\n')
    .replace(/\\u000a/gi, '\n')
    .replace(/\\u000d/gi, '\n')
    .replace(/\r\n?/g, '\n');
}

function tryValidateAndFormatPem(candidate: string): string | null {
  try {
    const keyObj = crypto.createPrivateKey({ key: candidate, format: 'pem' });
    return keyObj.export({ format: 'pem', type: 'pkcs8' }).toString();
  } catch {
    return null;
  }
}

function rebuildPemFromMatches(rawText: string): string | null {
  const match = rawText.match(
    /-----BEGIN\s+([A-Z0-9 ]+?)-----([\s\S]*?)-----END\s+\1-----/i
  );
  if (!match) return null;

  const pemLabel = match[1].trim().replace(/\s+/g, ' ').toUpperCase();
  const bodyClean = match[2].replace(/[\s"'\\,]+/g, '');
  if (!bodyClean) return null;

  const wrappedLines = bodyClean.match(/.{1,64}/g) || [];
  const canonical = `-----BEGIN ${pemLabel}-----\n${wrappedLines.join('\n')}\n-----END ${pemLabel}-----\n`;
  return tryValidateAndFormatPem(canonical);
}

function tryDecodeJsonCredentialSnippet(
  rawText: string
): { projectId?: string; clientEmail?: string; privateKey?: string } | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      project_id?: unknown;
      client_email?: unknown;
      private_key?: unknown;
    } | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      projectId: typeof parsed.project_id === 'string' ? parsed.project_id.trim() : undefined,
      clientEmail: typeof parsed.client_email === 'string' ? parsed.client_email.trim() : undefined,
      privateKey: typeof parsed.private_key === 'string' ? parsed.private_key : undefined,
    };
  } catch {
    return null;
  }
}

function tryParseSingleKeyCandidate(
  rawCandidate: string,
  inheritedProjectId?: string,
  inheritedClientEmail?: string
): ParsedServiceAccountKey {
  let candidate = rawCandidate.trim();
  let extractedProjectId = inheritedProjectId;
  let extractedClientEmail = inheritedClientEmail;

  if (!candidate) {
    return { privateKey: '', extractedProjectId, extractedClientEmail };
  }

  // 1. Quitar prefijos accidentales de JSON como: "private_key": "-----BEGIN..."
  candidate = candidate.replace(/^["']?private_key["']?\s*:\s*/i, '').trim();
  if (candidate.endsWith(',')) {
    candidate = candidate.slice(0, -1).trim();
  }
  candidate = stripOuterQuotes(candidate);

  // 2. Intentar decodificar si fue codificado en Base64 (PEM o JSON en base64)
  if (!candidate.includes('BEGIN') && /^[A-Za-z0-9+/=\s]+$/.test(candidate) && candidate.length > 80) {
    const compactB64 = candidate.replace(/\s+/g, '');
    try {
      const decodedText = Buffer.from(compactB64, 'base64').toString('utf8');
      if (decodedText.includes('BEGIN') && decodedText.includes('PRIVATE KEY')) {
        candidate = decodedText;
      } else if (decodedText.trim().startsWith('{')) {
        const jsonFromB64 = tryDecodeJsonCredentialSnippet(decodedText);
        if (jsonFromB64?.privateKey) {
          extractedProjectId = extractedProjectId || jsonFromB64.projectId;
          extractedClientEmail = extractedClientEmail || jsonFromB64.clientEmail;
          candidate = jsonFromB64.privateKey;
        }
      } else {
        // Probar si es DER PKCS#8 en Base64 sin encabezados PEM
        try {
          const derKey = crypto.createPrivateKey({
            key: Buffer.from(compactB64, 'base64'),
            format: 'der',
            type: 'pkcs8',
          });
          return {
            privateKey: derKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
            extractedProjectId,
            extractedClientEmail,
          };
        } catch {
          // Continuar con normalización estándar
        }
      }
    } catch {
      // No es UTF-8/Base64 válido, continuar
    }
  }

  // 3. Normalizar secuencias escapadas (\n, \\n, \r\n, \u000a) y comillas
  const unescaped = unescapeLiteralNewlines(stripOuterQuotes(candidate)).trim();

  // 4. Validación directa con Node crypto
  const directValid = tryValidateAndFormatPem(unescaped);
  if (directValid) {
    return {
      privateKey: directValid,
      extractedProjectId,
      extractedClientEmail,
    };
  }

  // 5. Reconstrucción canónica de PEM (maneja claves pegadas en una sola línea con espacios)
  const rebuiltValid = rebuildPemFromMatches(unescaped);
  if (rebuiltValid) {
    return {
      privateKey: rebuiltValid,
      extractedProjectId,
      extractedClientEmail,
    };
  }

  // 6. Último intento envolviendo cuerpo base64 limpio si el encabezado fue omitido o cortado
  const rawOnlyB64 = unescaped
    .replace(/-----BEGIN[^-]*-----/gi, '')
    .replace(/-----END[^-]*-----/gi, '')
    .replace(/[\s"'\\,]+/g, '');
  if (rawOnlyB64.length >= 128 && /^[A-Za-z0-9+/=]+$/.test(rawOnlyB64)) {
    const wrapped = (rawOnlyB64.match(/.{1,64}/g) || []).join('\n');
    const wrappedPkcs8 = tryValidateAndFormatPem(
      `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----\n`
    );
    if (wrappedPkcs8) {
      return {
        privateKey: wrappedPkcs8,
        extractedProjectId,
        extractedClientEmail,
      };
    }
    const wrappedRsa = tryValidateAndFormatPem(
      `-----BEGIN RSA PRIVATE KEY-----\n${wrapped}\n-----END RSA PRIVATE KEY-----\n`
    );
    if (wrappedRsa) {
      return {
        privateKey: wrappedRsa,
        extractedProjectId,
        extractedClientEmail,
      };
    }
  }

  // Diagnóstico seguro (sin exponer bytes de la clave)
  const hasBegin = /-----BEGIN/i.test(unescaped);
  const hasEnd = /-----END/i.test(unescaped);
  const detectedLen = unescaped.length;
  let parseError = `FIREBASE_PRIVATE_KEY no tiene un formato PEM PKCS#8 válido (longitud detectada: ${detectedLen} caracteres).`;
  if (!hasBegin || !hasEnd) {
    parseError = `FIREBASE_PRIVATE_KEY está incompleta o sin encabezados PEM (longitud detectada: ${detectedLen} caracteres; debe incluir el bloque completo entre BEGIN PRIVATE KEY y END PRIVATE KEY, o usar FIREBASE_SERVICE_ACCOUNT_JSON).`;
  } else if (rawOnlyB64.length < 200) {
    parseError = `FIREBASE_PRIVATE_KEY está truncada (longitud detectada: ${detectedLen} caracteres). Copie el campo private_key completo del JSON de Firebase o use FIREBASE_SERVICE_ACCOUNT_JSON.`;
  } else {
    parseError = `FIREBASE_PRIVATE_KEY contiene caracteres inválidos o truncados en el bloque Base64 (longitud detectada: ${detectedLen} caracteres).`;
  }

  return {
    privateKey: unescaped,
    extractedProjectId,
    extractedClientEmail,
    parseError,
  };
}

function parseServiceAccountPrivateKey(
  rawKeyEnv?: string,
  rawServiceAccountJsonEnv?: string
): ParsedServiceAccountKey {
  const keyText = (rawKeyEnv || '').trim();
  const jsonText = (rawServiceAccountJsonEnv || '').trim();

  // 0. Evaluar primero FIREBASE_SERVICE_ACCOUNT_JSON / GOOGLE_CREDENTIALS_JSON si está presente
  if (jsonText) {
    const jsonSourceCandidate = stripOuterQuotes(jsonText);
    let parsedJsonCreds = tryDecodeJsonCredentialSnippet(jsonSourceCandidate);
    if (!parsedJsonCreds && /^[A-Za-z0-9+/=\s]+$/.test(jsonSourceCandidate) && jsonSourceCandidate.length > 80) {
      try {
        const decoded = Buffer.from(jsonSourceCandidate.replace(/\s+/g, ''), 'base64').toString('utf8');
        parsedJsonCreds = tryDecodeJsonCredentialSnippet(decoded);
      } catch {
        // Ignorar si no es base64 válido
      }
    }
    if (parsedJsonCreds?.privateKey) {
      const fromJsonResult = tryParseSingleKeyCandidate(
        parsedJsonCreds.privateKey,
        parsedJsonCreds.projectId,
        parsedJsonCreds.clientEmail
      );
      if (!fromJsonResult.parseError) {
        return fromJsonResult;
      }
    }
  }

  // 1. Revisar si se pegó el JSON completo directamente dentro de FIREBASE_PRIVATE_KEY
  if (keyText.startsWith('{')) {
    const inlineJson = tryDecodeJsonCredentialSnippet(keyText);
    if (inlineJson?.privateKey) {
      return tryParseSingleKeyCandidate(
        inlineJson.privateKey,
        inlineJson.projectId,
        inlineJson.clientEmail
      );
    }
  }

  return tryParseSingleKeyCandidate(keyText);
}

function readAppletConfigDatabaseMatch(targetProjectId: string): string {
  if (!targetProjectId) return '';
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return '';
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
    } | null;
    if (
      raw?.projectId &&
      raw.projectId.trim() === targetProjectId &&
      raw.firestoreDatabaseId &&
      raw.firestoreDatabaseId.trim() &&
      raw.firestoreDatabaseId.trim() !== '(default)'
    ) {
      return raw.firestoreDatabaseId.trim();
    }
  } catch {
    // Ignorar si firebase-applet-config.json no existe o no es legible
  }
  return '';
}

export function getFirestoreEnvConfig(): FirestoreEnvConfig & { keyParseError?: string } {
  const parsedKey = parseServiceAccountPrivateKey(
    process.env.FIREBASE_PRIVATE_KEY,
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_CREDENTIALS_JSON
  );
  const projectId =
    stripOuterQuotes(process.env.FIREBASE_PROJECT_ID || '') ||
    parsedKey.extractedProjectId ||
    '';
  const clientEmail =
    stripOuterQuotes(process.env.FIREBASE_CLIENT_EMAIL || '') ||
    parsedKey.extractedClientEmail ||
    '';
  const privateKey = parsedKey.privateKey;
  const rawDbId = stripOuterQuotes(process.env.FIREBASE_DATABASE_ID || '');
  const isDefaultDbAlias =
    !rawDbId || rawDbId === '(default)' || rawDbId.toLowerCase() === 'default';
  const databaseId = isDefaultDbAlias
    ? readAppletConfigDatabaseMatch(projectId) || '(default)'
    : rawDbId;
  const collectionName =
    stripOuterQuotes(process.env.FIREBASE_COLLECTION || '') || DEFAULT_COLLECTION_NAME;
  const documentId =
    stripOuterQuotes(process.env.FIREBASE_DOCUMENT_ID || '') || DEFAULT_DOCUMENT_ID;

  const hasProjectId = Boolean(projectId);
  const hasClientEmail = Boolean(clientEmail);
  const hasPrivateKey = Boolean(privateKey);
  const hasValidPrivateKey = hasPrivateKey && !parsedKey.parseError;

  return {
    configured: Boolean(hasProjectId && hasClientEmail && hasPrivateKey),
    projectId,
    clientEmail,
    privateKey,
    databaseId,
    collectionName,
    documentId,
    keyParseError: parsedKey.parseError,
    envChecklist: {
      hasProjectId,
      hasClientEmail,
      hasPrivateKey,
      hasValidPrivateKey,
      hasExplicitDatabaseId: Boolean(rawDbId),
      projectIdPreview: hasProjectId ? projectId : null,
      databaseId,
    },
  };
}

export function hasFirebaseCredentialsConfigured(): boolean {
  const cfg = getFirestoreEnvConfig();
  return cfg.configured && !cfg.keyParseError;
}

export function sanitizeFirestoreErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Error desconocido de Firestore');
  return raw
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_KEY]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
}

function withTimeout<T>(label: string, promise: Promise<T>, ms: number = FIRESTORE_OP_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout (${ms}ms) en operación Firestore: ${label}`));
    }, ms);
    timer.unref?.();
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });
}

function getOrInitializeFirestore(): { db: Firestore; config: FirestoreEnvConfig } {
  const config = getFirestoreEnvConfig();
  if (!config.configured) {
    throw new Error('Variables FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL o FIREBASE_PRIVATE_KEY no configuradas.');
  }
  if (config.keyParseError) {
    throw new Error(config.keyParseError);
  }

  const signature = crypto
    .createHash('sha256')
    .update(`${config.projectId}|${config.clientEmail}|${config.privateKey}|${config.databaseId}`)
    .digest('hex');

  if (cachedFirestore && cachedSignature === signature && cachedResolvedConfig) {
    return { db: cachedFirestore, config };
  }

  const appName = `${FIRESTORE_APP_NAME}-${signature.slice(0, 8)}`;
  let app: App | undefined = getApps().find((a) => a.name === appName);
  if (!app) {
    app = initializeApp(
      {
        credential: cert({
          projectId: config.projectId,
          clientEmail: config.clientEmail,
          privateKey: config.privateKey,
        }),
        projectId: config.projectId,
      },
      appName
    );
  }

  const firestore =
    config.databaseId && config.databaseId !== '(default)'
      ? getFirestore(app, config.databaseId)
      : getFirestore(app);

  try {
    firestore.settings({ ignoreUndefinedProperties: true });
  } catch {
    // Las opciones pueden haber sido bloqueadas tras la primera llamada a Firestore
  }

  cachedFirestore = firestore;
  cachedSignature = signature;
  cachedResolvedConfig = config;

  return { db: firestore, config };
}

function decodeStoredPayload(rawText: string, encoding?: string): Record<string, unknown> {
  const jsonText =
    encoding === 'gzip+base64'
      ? zlib.gunzipSync(Buffer.from(rawText, 'base64')).toString('utf8')
      : rawText;
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('El documento de Firestore no contiene un objeto DatabaseState válido.');
  }
  return parsed as Record<string, unknown>;
}

export async function readDatabaseStateFromFirestore(): Promise<FirestoreReadResult> {
  const { db, config } = getOrInitializeFirestore();
  const collectionRef = db.collection(config.collectionName);
  const docRef = collectionRef.doc(config.documentId);
  const snap = await withTimeout('read_state_doc', docRef.get());

  if (!snap.exists) {
    lastKnownChunkCount = 0;
    return {
      exists: false,
      state: null,
      byteSize: 0,
      updatedAt: null,
    };
  }

  const docData = (snap.data() || {}) as Record<string, unknown>;
  const updatedAt = typeof docData.updatedAt === 'string' ? docData.updatedAt : null;

  if (docData.chunked === true && Number(docData.chunkCount) > 0) {
    const chunkCount = Math.floor(Number(docData.chunkCount));
    lastKnownChunkCount = chunkCount;
    const chunkSnaps = await withTimeout(
      'read_state_chunks',
      Promise.all(
        Array.from({ length: chunkCount }, (_, idx) =>
          collectionRef.doc(`${config.documentId}_chunk_${idx}`).get()
        )
      )
    );

    const parts: string[] = [];
    for (let idx = 0; idx < chunkSnaps.length; idx++) {
      const cSnap = chunkSnaps[idx];
      if (!cSnap.exists) {
        throw new Error(`Falta fragmento ${idx} de estado en Firestore (${config.collectionName}).`);
      }
      const cData = cSnap.data() as { payload?: string } | undefined;
      if (typeof cData?.payload !== 'string') {
        throw new Error(`Fragmento ${idx} inválido en Firestore (${config.collectionName}).`);
      }
      parts.push(cData.payload);
    }

    const joined = parts.join('');
    const encoding = typeof docData.encoding === 'string' ? docData.encoding : 'json';
    const state = decodeStoredPayload(joined, encoding);
    const byteSize =
      typeof docData.stateByteSize === 'number'
        ? docData.stateByteSize
        : Buffer.byteLength(JSON.stringify(state), 'utf8');

    return { exists: true, state, byteSize, updatedAt };
  }

  lastKnownChunkCount = 0;

  if (typeof docData.stateJson === 'string') {
    const encoding = typeof docData.encoding === 'string' ? docData.encoding : 'json';
    const state = decodeStoredPayload(docData.stateJson, encoding);
    const byteSize =
      typeof docData.stateByteSize === 'number'
        ? docData.stateByteSize
        : Buffer.byteLength(docData.stateJson, 'utf8');
    return { exists: true, state, byteSize, updatedAt };
  }

  if (docData.data && typeof docData.data === 'object' && !Array.isArray(docData.data)) {
    const state = docData.data as Record<string, unknown>;
    return {
      exists: true,
      state,
      byteSize: Buffer.byteLength(JSON.stringify(state), 'utf8'),
      updatedAt,
    };
  }

  if (Array.isArray(docData.users)) {
    return {
      exists: true,
      state: docData,
      byteSize: Buffer.byteLength(JSON.stringify(docData), 'utf8'),
      updatedAt,
    };
  }

  throw new Error(
    `El documento ${config.collectionName}/${config.documentId} en Firestore no tiene un formato reconocido.`
  );
}

export async function writeDatabaseStateToFirestore(state: unknown): Promise<FirestoreWriteResult> {
  const { db, config } = getOrInitializeFirestore();
  const collectionRef = db.collection(config.collectionName);
  const docRef = collectionRef.doc(config.documentId);

  const serialized = JSON.stringify(state);
  const rawByteSize = Buffer.byteLength(serialized, 'utf8');
  const checksumSha256 = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
  const nowIso = new Date().toISOString();

  const previousChunkCount = lastKnownChunkCount;

  if (rawByteSize <= SINGLE_DOC_SAFE_BYTE_LIMIT) {
    const batch = db.batch();
    batch.set(docRef, {
      schemaVersion: 1,
      encoding: 'json',
      chunked: false,
      chunkCount: 0,
      stateByteSize: rawByteSize,
      storedByteSize: rawByteSize,
      checksumSha256,
      updatedAt: nowIso,
      stateJson: serialized,
    });
    for (let idx = 0; idx < previousChunkCount; idx++) {
      batch.delete(collectionRef.doc(`${config.documentId}_chunk_${idx}`));
    }
    await withTimeout('write_single_doc', batch.commit());
    lastKnownChunkCount = 0;
    return {
      byteSize: rawByteSize,
      storedByteSize: rawByteSize,
      chunked: false,
      chunkCount: 0,
      updatedAt: nowIso,
    };
  }

  // Compresión gzip+base64 automática si el estado supera 750 KB para mantenerse bajo el límite de 1 MiB de Firestore
  const compressedB64 = zlib.gzipSync(Buffer.from(serialized, 'utf8')).toString('base64');
  const compressedByteSize = Buffer.byteLength(compressedB64, 'utf8');

  if (compressedByteSize <= SINGLE_DOC_SAFE_BYTE_LIMIT) {
    const batch = db.batch();
    batch.set(docRef, {
      schemaVersion: 1,
      encoding: 'gzip+base64',
      chunked: false,
      chunkCount: 0,
      stateByteSize: rawByteSize,
      storedByteSize: compressedByteSize,
      checksumSha256,
      updatedAt: nowIso,
      stateJson: compressedB64,
    });
    for (let idx = 0; idx < previousChunkCount; idx++) {
      batch.delete(collectionRef.doc(`${config.documentId}_chunk_${idx}`));
    }
    await withTimeout('write_compressed_single_doc', batch.commit());
    lastKnownChunkCount = 0;
    return {
      byteSize: rawByteSize,
      storedByteSize: compressedByteSize,
      chunked: false,
      chunkCount: 0,
      updatedAt: nowIso,
    };
  }

  // Fragmentación transparente si incluso comprimido supera 750 KB
  const chunks: string[] = [];
  for (let offset = 0; offset < compressedB64.length; offset += CHUNK_CHAR_SIZE) {
    chunks.push(compressedB64.slice(offset, offset + CHUNK_CHAR_SIZE));
  }

  const batch = db.batch();
  batch.set(docRef, {
    schemaVersion: 1,
    encoding: 'gzip+base64',
    chunked: true,
    chunkCount: chunks.length,
    stateByteSize: rawByteSize,
    storedByteSize: compressedByteSize,
    checksumSha256,
    updatedAt: nowIso,
  });
  for (let idx = 0; idx < chunks.length; idx++) {
    batch.set(collectionRef.doc(`${config.documentId}_chunk_${idx}`), {
      index: idx,
      updatedAt: nowIso,
      payload: chunks[idx],
    });
  }
  for (let idx = chunks.length; idx < previousChunkCount; idx++) {
    batch.delete(collectionRef.doc(`${config.documentId}_chunk_${idx}`));
  }

  await withTimeout('write_chunked_docs', batch.commit());
  lastKnownChunkCount = chunks.length;
  return {
    byteSize: rawByteSize,
    storedByteSize: compressedByteSize,
    chunked: true,
    chunkCount: chunks.length,
    updatedAt: nowIso,
  };
}
