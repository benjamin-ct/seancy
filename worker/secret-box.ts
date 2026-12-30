// Chiffrement (AES-256-GCM) de ce qui ne doit pas être lisible dans une copie
// de la base. Contrairement aux jetons de session, hachés (worker/auth.ts), ces
// valeurs doivent pouvoir être relues. Vérifié par scripts/verify-integrations.ts.

const PREFIX = "v1.";
const IV_LENGTH = 12;
const MIN_SECRET_LENGTH = 32;

const encoder = new TextEncoder();

/** Secret utilisable, ou `null` s'il manque ou s'il est trop court pour protéger quoi que ce soit. */
export function usableSecret(secret: string | undefined): string | null {
  const trimmed = secret?.trim() ?? "";
  return trimmed.length >= MIN_SECRET_LENGTH ? trimmed : null;
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: encoder.encode("seancy secret-box v1"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** `context` : à qui appartient la valeur. Recopiée ailleurs, elle ne se déchiffre pas. */
export async function seal(secret: string, text: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    await deriveKey(secret),
    encoder.encode(text)
  );
  const bytes = new Uint8Array([...iv, ...new Uint8Array(encrypted)]);
  return PREFIX + btoa(String.fromCharCode(...bytes));
}

/** `null` si le secret a changé, ou si la valeur a été modifiée ou déplacée. */
export async function unseal(
  secret: string,
  sealed: string,
  context: string
): Promise<string | null> {
  if (!sealed.startsWith(PREFIX)) {
    return null;
  }
  try {
    const bytes = Uint8Array.from(atob(sealed.slice(PREFIX.length)), (c) => c.charCodeAt(0));
    const text = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.subarray(0, IV_LENGTH),
        additionalData: encoder.encode(context),
      },
      await deriveKey(secret),
      bytes.subarray(IV_LENGTH)
    );
    return new TextDecoder().decode(text);
  } catch {
    return null;
  }
}
