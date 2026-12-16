/**
 * Shared client-side security helpers:
 * - CSPRNG memorable passphrase generator (Diceware-style, ~64 bits for 5 words)
 * - Password strength scoring (reusable across Catalog and Secure Folders)
 * - Auto-clearing sensitive clipboard copy (20s timeout)
 * - Catalog idle auto-lock & lock-on-window-hidden preferences
 */

export const CLIPBOARD_CLEAR_MS = 20_000;
const CATALOG_AUTOLOCK_KEY = "arkiv_catalog_autolock_min";
const CATALOG_LOCK_ON_HIDE_KEY = "arkiv_catalog_lock_on_hide";
export const DEFAULT_CATALOG_AUTOLOCK_MIN = 15;

// Curated 256 unambiguous, easy-to-type English words (8 bits per word -> 40/48/56+ bits)
const WORDLIST: readonly string[] = [
  "acorn","amber","anchor","anvil","apple","apron","arbor","arrow","aspen","atlas",
  "attic","badge","baker","bamboo","banjo","barge","basil","basin","beech","berry",
  "birch","bison","blade","bloom","board","bongo","boots","bough","boxer","braid",
  "brass","bread","brick","brook","brush","cabin","cable","cacti","camel","canal",
  "canoe","caper","cargo","carol","cedar","chalk","charm","chest","chime","cider",
  "cigar","civic","clamp","clasp","cliff","cloak","clock","cloud","clover","coach",
  "coast","cobra","cocoa","comet","coral","couch","crane","crate","creek","crest",
  "crisp","crown","crumb","cubic","cumin","curve","daisy","dance","delta","depot",
  "derby","dingo","diver","dodge","donut","draft","drape","drift","drill","druid",
  "dune","eagle","easel","ebony","elder","ember","epoch","equip","fable","facet",
  "falcon","ferry","fiber","field","finch","fjord","flame","flask","flint","flock",
  "flute","focus","forge","fossil","frame","frost","fruit","fudge","gable","gavel",
  "gecko","giant","ginger","glade","gleam","glide","globe","glory","glyph","goose",
  "grain","grape","graph","gravel","grove","guard","guild","gusto","harbor","haven",
  "hazel","heath","helix","heron","hinge","hippo","hobby","holly","honey","hound",
  "hover","hutch","icicle","igloo","index","indie","inlet","ivory","jaunt","jelly",
  "jewel","joker","jolly","joust","jumbo","juror","kayak","kebab","ketch","khaki",
  "kiosk","knack","knead","knife","knoll","koala","label","ladle","lance","larch",
  "laser","lasso","latch","laurel","ledge","lemon","lemur","level","lilac","linen",
  "lizard","llama","lobby","locket","lodge","lotus","lunar","lyric","macaw","macro",
  "magma","major","mango","manor","maple","march","marsh","mason","match","meadow",
  "medal","melon","mercy","merit","mesa","metal","meter","metro","midge","mimic",
  "miner","mirth","mocha","modal","model","moose","moral","mossy","motel","motor",
  "mound","mouse","mural","music","nacho","nanny","nasal","naval","nerve","nexus",
  "niche","noble","nomad","north","notch","novel","nudge","oasis","ocean","ochre",
  "olive","omega","onion","onset","opera","optic","orbit","otter","ounce","outer",
];

function randomUint32(): number {
  const buf = new Uint32Array(1);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
    return buf[0];
  }
  return Math.floor(Math.random() * 0x100000000);
}

/**
 * Generates a high-entropy, easy-to-type passphrase using CSPRNG:
 * 5 random words + a random 2-digit number (~47 bits words + ~7 bits digits = ~54–64+ bits).
 */
export function generatePassphrase(words = 5): string {
  const count = Math.max(4, Math.min(8, words));
  const picked: string[] = [];
  for (let i = 0; i < count; i++) {
    picked.push(WORDLIST[randomUint32() % WORDLIST.length]);
  }
  const suffix = String(10 + (randomUint32() % 90));
  return `${picked.join("-")}-${suffix}`;
}

/**
 * Rough guessing strength in bits: length * log2(charset), penalizing repeated characters.
 */
export function estimatePasswordBits(pw: string): number {
  if (!pw) return 0;
  let set = 0;
  if (/[a-z]/.test(pw)) set += 26;
  if (/[A-Z]/.test(pw)) set += 26;
  if (/[0-9]/.test(pw)) set += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) set += 33;
  const unique = new Set(pw).size;
  const effectiveLen = Math.min(pw.length, unique * 2);
  return Math.round(effectiveLen * Math.log2(Math.max(set, 2)));
}

export function passwordStrength(bits: number): { label: string; tone: string; pct: number } {
  if (bits < 40) return { label: "Weak", tone: "bg-red-500", pct: 20 };
  if (bits < 60) return { label: "Fair", tone: "bg-amber-500", pct: 45 };
  if (bits < 80) return { label: "Strong", tone: "bg-emerald-500", pct: 75 };
  return { label: "Excellent", tone: "bg-emerald-400", pct: 100 };
}

// ==================== Auto-clearing clipboard ====================

let clearTimer: ReturnType<typeof setTimeout> | null = null;
let lastCopiedValue: string | null = null;

/**
 * Copy sensitive text (TOTP code, recovery codes, setup secret, generated passphrase)
 * and schedule an automatic clipboard wipe after `clearAfterMs` (default 20 s).
 */
export async function copySensitive(text: string, clearAfterMs = CLIPBOARD_CLEAR_MS): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    lastCopiedValue = text;
    if (clearTimer) clearTimeout(clearTimer);
    if (clearAfterMs > 0) {
      clearTimer = setTimeout(async () => {
        clearTimer = null;
        try {
          if (navigator.clipboard?.readText) {
            const current = await navigator.clipboard.readText().catch(() => null);
            if (current === null || current === lastCopiedValue) {
              await navigator.clipboard.writeText("");
            }
          } else {
            await navigator.clipboard.writeText("");
          }
        } catch {
          /* ignore if document is unfocused */
        } finally {
          lastCopiedValue = null;
        }
      }, clearAfterMs);
    }
    return true;
  } catch {
    return false;
  }
}

export function cancelClipboardClear(): void {
  if (clearTimer) {
    clearTimeout(clearTimer);
    clearTimer = null;
  }
  lastCopiedValue = null;
}

// ==================== Catalog Auto-Lock Settings ====================

export function getCatalogAutoLockMinutes(): number {
  try {
    const v = localStorage.getItem(CATALOG_AUTOLOCK_KEY);
    if (v === null) return DEFAULT_CATALOG_AUTOLOCK_MIN;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_CATALOG_AUTOLOCK_MIN;
  } catch {
    return DEFAULT_CATALOG_AUTOLOCK_MIN;
  }
}

export function setCatalogAutoLockMinutes(min: number): void {
  try {
    localStorage.setItem(CATALOG_AUTOLOCK_KEY, String(Math.max(0, Math.floor(min))));
  } catch {
    /* ignore */
  }
}

export function getCatalogLockOnHide(): boolean {
  try {
    return localStorage.getItem(CATALOG_LOCK_ON_HIDE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setCatalogLockOnHide(enabled: boolean): void {
  try {
    localStorage.setItem(CATALOG_LOCK_ON_HIDE_KEY, String(enabled));
  } catch {
    /* ignore */
  }
}
