/**
 * The database wallet the user picked for Database import.
 *
 * It lives only in this browser tab's memory (this module), so it survives moving between screens but not a
 * reload or closing the tab. It is sent with each import; the server unpacks it for that import alone and
 * deletes it straight after. Nothing here writes it to storage.
 */
export const WALLET_MAX_BYTES = 512 * 1024; // same limit as the server (backend/onnx_forge/wallet.py)

let held: File | null = null;

export const heldWallet = (): File | null => held;
export const holdWallet = (file: File | null): void => {
  held = file;
};

/** A reason the file can't be a wallet, or null if it looks fine. */
export function walletProblem(file: File): string | null {
  if (!file.name.toLowerCase().endsWith(".zip")) return "Choose the wallet .zip file exactly as you downloaded it, without unzipping it.";
  if (file.size > WALLET_MAX_BYTES) return "That file is larger than 512 KB, so it is not a database wallet. Choose the wallet .zip you downloaded from the database.";
  return null;
}

export function walletBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("The wallet file could not be read. Choose it again."));
    reader.readAsDataURL(file);
  });
}
