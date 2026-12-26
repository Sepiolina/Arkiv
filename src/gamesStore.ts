import { useEffect, useSyncExternalStore } from "react";
import { gamePicture, listGames } from "./api";
import type { Game, GamePicture } from "./types";

/** The list of games, shared by the Games page and Ctrl+K. */
let games: Game[] | null = null;
const pictures = new Map<number, GamePicture | null>();
const waiting: number[] = [];
const asked = new Set<number>();
let running = 0;
let round = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export const loadGames = async (): Promise<Game[]> => {
  const mine = round;
  const next = await listGames();
  if (mine === round) {
    games = next;
    changed();
  }
  return next;
};
export const useGames = () => useSyncExternalStore(subscribe, () => games);

/** Put changed or new games in the list without asking for all of it again. */
export const keepGames = (some: Game[]) => {
  const list = [...(games ?? [])];
  for (const g of some) {
    const i = list.findIndex((x) => x.id === g.id);
    if (i < 0) list.push(g);
    else list[i] = g;
  }
  games = list;
  changed();
};
export const dropGame = (id: number) => {
  games = (games ?? []).filter((g) => g.id !== id);
  pictures.delete(id);
  asked.delete(id);
  changed();
};

const next = () => {
  // A few at a time: Windows draws the icons, and other work goes on meanwhile.
  while (running < 3 && waiting.length) {
    const id = waiting.shift()!;
    const mine = round;
    running++;
    void gamePicture(id)
      .catch(() => null)
      .then((p) => {
        running--;
        if (mine === round) {
          pictures.set(id, p);
          changed();
        }
        next();
      });
  }
};
const ask = (id: number) => {
  if (asked.has(id)) return;
  asked.add(id);
  waiting.push(id);
  next();
};
/** Look again, for example after another picture was chosen. The old one stays until then. */
export const refreshPicture = (id: number) => {
  asked.delete(id);
  ask(id);
};
/** undefined while loading, null when there is none. */
export const useGamePicture = (id: number) => {
  const pic = useSyncExternalStore(subscribe, () => pictures.get(id));
  useEffect(() => ask(id), [id]);
  return pic;
};

/** Leave nothing behind (the catalog is locked, or a test ended). */
export const forgetGames = () => {
  round++;
  games = null;
  pictures.clear();
  asked.clear();
  waiting.length = 0;
  changed();
};

/** Files that can be put on the Games page. */
export const isProgram = (name: string) => /\.(exe|lnk|url|bat|cmd|appimage|desktop|x86_64|app)$/i.test(name);
