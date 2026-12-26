/**
 * Un fichier en base64 : le contenu voyage dans le corps JSON, faute de
 * pouvoir installer un analyseur `multipart` hors ligne (`HRP-045`).
 */
export async function enBase64(fichier: File): Promise<string> {
  const octets = new Uint8Array(await fichier.arrayBuffer());
  let binaire = '';
  for (const octet of octets) binaire += String.fromCharCode(octet);
  return btoa(binaire);
}
