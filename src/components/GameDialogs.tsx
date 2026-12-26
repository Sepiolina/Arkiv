import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, FolderOpen, Gamepad2, ImagePlus, Loader2, Search, X } from "lucide-react";
import { addGames, errorMessage, findGames, isTauri, pickFile, removeGame, setGamePicture, showGame, updateGame } from "../api";
import { fold } from "../find";
import { dropGame, keepGames, refreshPicture, useGamePicture } from "../gamesStore";
import type { FoundGame, Game } from "../types";
import { GamePictureBox } from "./GamePictureBox";
import { Overlay } from "./Overlay";

const field =
  "w-full px-3 py-2 bg-neutral-950 border border-neutral-700 rounded-lg text-xs text-neutral-100 placeholder:text-neutral-600 focus:outline-hidden focus:border-emerald-500";
const plain =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-neutral-800 text-neutral-200 hover:bg-neutral-700 border border-neutral-700 transition-colors cursor-pointer disabled:opacity-50";
const strong =
  "inline-flex items-center justify-center gap-1.5 px-4 py-1.5 rounded-lg text-xs bg-emerald-600 text-white hover:bg-emerald-500 font-medium transition-colors cursor-pointer disabled:opacity-50";

const useEscape = (close: () => void) => {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
};

const Head: React.FC<{ title: string; onClose: () => void }> = ({ title, onClose }) => (
  <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between gap-3 shrink-0">
    <h2 className="text-sm font-semibold text-neutral-100 truncate">{title}</h2>
    <button
      type="button"
      aria-label="Close"
      onClick={onClose}
      className="p-1 rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer"
    >
      <X className="w-4 h-4" />
    </button>
  </div>
);

/** Name, picture and place of one game. `fresh`: it was put on the list just now. */
export const GameDialog: React.FC<{ game: Game; fresh?: boolean; onClose: () => void }> = ({ game, fresh, onClose }) => {
  const [name, setName] = useState(game.name);
  const [args, setArgs] = useState(game.args);
  const [more, setMore] = useState(!!game.args);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picture = useGamePicture(game.id);
  const nameBox = useRef<HTMLInputElement>(null);
  useEscape(onClose);
  useEffect(() => nameBox.current?.select(), []);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim() === game.name && args.trim() === game.args) return onClose();
    if (await run(async () => keepGames([await updateGame(game.id, { name, args })]))) onClose();
  };
  const choosePicture = () =>
    run(async () => {
      const p = await pickFile("Choose a picture for this game");
      if (!p) return;
      await setGamePicture(game.id, p);
      refreshPicture(game.id);
    });
  const usualPicture = () =>
    run(async () => {
      await setGamePicture(game.id, null);
      refreshPicture(game.id);
    });
  const chooseProgram = () =>
    run(async () => {
      const p = await pickFile("Choose the file that starts the game");
      if (!p) return;
      keepGames([await updateGame(game.id, { path: p })]);
      refreshPicture(game.id);
    });

  return (
    <Overlay aria-label={fresh ? "Added to your games" : `Change ${game.name}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        onSubmit={save}
        className="w-full max-w-lg max-h-full flex flex-col bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden"
      >
        <Head title={fresh ? "Added to your games" : "Change this game"} onClose={onClose} />
        <div className="p-5 flex gap-4 overflow-y-auto min-h-0">
          <div className="w-28 shrink-0 space-y-2">
            <GamePictureBox game={game} className="w-28 h-36 rounded-lg" />
            <button type="button" disabled={busy || !isTauri()} onClick={choosePicture} className={`${plain} w-full px-1`}>
              <ImagePlus className="w-3.5 h-3.5" /> Picture
            </button>
            {picture?.cover && (
              <button
                type="button"
                disabled={busy || !isTauri()}
                onClick={usualPicture}
                className="w-full text-[12px] text-neutral-400 hover:text-neutral-200 underline cursor-pointer"
              >
                Use the usual one
              </button>
            )}
          </div>
          <div className="flex-1 min-w-0 space-y-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-neutral-300">Name</span>
              <input ref={nameBox} value={name} onChange={(e) => setName(e.target.value)} className={field} maxLength={200} />
            </label>
            <div className="space-y-1">
              <span className="text-xs font-medium text-neutral-300">Starts</span>
              <p className={`text-[12px] break-all ${game.state === "ready" ? "text-neutral-400" : "text-amber-300"}`}>{game.path}</p>
              {game.state === "missing" && <p className="text-[12px] text-neutral-400">It isn't there any more. Show Arkiv where it is now.</p>}
              {game.state === "away" && <p className="text-[12px] text-neutral-400">Its drive isn't plugged in.</p>}
              <div className="flex flex-wrap gap-2 pt-1">
                <button type="button" disabled={busy || !isTauri()} onClick={chooseProgram} className={game.state === "missing" ? strong : plain}>
                  {game.state === "missing" ? "Show where it is" : "Choose another file"}
                </button>
                {game.state === "ready" && (
                  <button type="button" onClick={() => void run(() => showGame(game.id))} className={plain}>
                    <FolderOpen className="w-3.5 h-3.5" /> Open its folder
                  </button>
                )}
              </div>
            </div>
            {more ? (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-neutral-300">Start options</span>
                <input value={args} onChange={(e) => setArgs(e.target.value)} placeholder="Such as -windowed" className={`${field} font-mono`} />
                <span className="block text-[12px] text-neutral-500">Most games need none.</span>
              </label>
            ) : (
              <button type="button" onClick={() => setMore(true)} className="flex items-center gap-1 text-[12px] text-neutral-400 hover:text-neutral-200 cursor-pointer">
                <ChevronDown className="w-3.5 h-3.5" /> More options
              </button>
            )}
            {error && (
              <p role="alert" className="text-xs text-red-300">
                {error}
              </p>
            )}
          </div>
        </div>
        <div className="px-5 py-3 border-t border-neutral-800 flex flex-wrap items-center gap-2 shrink-0">
          {removing ? (
            <>
              <span className="text-xs text-neutral-300 mr-auto">Take it off the list? The game itself stays on your computer.</span>
              <button type="button" onClick={() => setRemoving(false)} className={plain}>
                Keep
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (await run(() => removeGame(game.id))) {
                    dropGame(game.id);
                    onClose();
                  }
                }}
                className={`${plain} text-red-300`}
              >
                Take off
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => setRemoving(true)} className="mr-auto text-[12px] text-neutral-400 hover:text-red-300 cursor-pointer">
                Take off the list
              </button>
              {!fresh && (
                <button type="button" onClick={onClose} className={plain}>
                  Cancel
                </button>
              )}
              <button type="submit" disabled={busy || !name.trim()} className={strong}>
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} {fresh ? "Done" : "Save"}
              </button>
            </>
          )}
        </div>
      </form>
    </Overlay>
  );
};

/** Games found on the drives, to put on the list in one go. */
export const FindGamesDialog: React.FC<{ onClose: () => void; onAdded: (games: Game[]) => void; onPick: () => void }> = ({
  onClose,
  onAdded,
  onPick,
}) => {
  const [found, setFound] = useState<FoundGame[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [others, setOthers] = useState(false);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);

  useEffect(() => {
    let on = true;
    findGames()
      .then((f) => {
        if (!on) return;
        setFound(f);
        setPicked(new Set(f.filter((x) => x.game).map((x) => x.path)));
        setOthers(!f.some((x) => x.game));
      })
      .catch((e) => {
        if (!on) return;
        setFound([]);
        setError(errorMessage(e));
      });
    return () => {
      on = false;
    };
  }, []);

  const fits = useMemo(() => {
    const q = fold(filter.trim());
    return (found ?? []).filter((f) => !q || fold(f.name).includes(q) || fold(f.path).includes(q));
  }, [found, filter]);
  const games = fits.filter((f) => f.game);
  const programs = fits.filter((f) => !f.game);

  const row = (f: FoundGame) => (
    <label key={f.path} className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-neutral-800/60 cursor-pointer">
      <input
        type="checkbox"
        checked={picked.has(f.path)}
        onChange={() =>
          setPicked((prev) => {
            const next = new Set(prev);
            if (!next.delete(f.path)) next.add(f.path);
            return next;
          })
        }
        className="w-4 h-4 rounded border-neutral-700 bg-neutral-800 text-emerald-500 cursor-pointer"
      />
      <span className="min-w-0">
        <span className="block text-xs font-medium text-neutral-100 truncate">{f.name}</span>
        <span className="block text-[12px] text-neutral-500 truncate" title={f.path}>
          {f.path}
        </span>
      </span>
    </label>
  );

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      onAdded(await addGames((found ?? []).filter((f) => picked.has(f.path)).map(({ path, name }) => ({ path, name }))));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Overlay aria-label="Find games" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-lg max-h-full flex flex-col bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden">
        <Head title="Find games" onClose={onClose} />
        {found === null ? (
          <div className="py-14 flex flex-col items-center gap-3 text-xs text-neutral-400" role="status">
            <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
            Looking through your drives…
          </div>
        ) : found.length === 0 ? (
          <div className="py-12 px-6 text-center space-y-3">
            <Gamepad2 className="w-8 h-8 mx-auto text-neutral-500" />
            <p className="text-xs text-neutral-300">{error ?? "No new games found."}</p>
            <p className="text-[12px] text-neutral-500 max-w-sm mx-auto">
              Arkiv looks in the usual game folders and in everything in your Library. You can always choose a game yourself.
            </p>
            <button type="button" onClick={onPick} className={strong}>
              Choose it myself
            </button>
          </div>
        ) : (
          <>
            {found.length > 12 && (
              <div className="px-5 pt-3 relative shrink-0">
                <Search className="w-3.5 h-3.5 absolute left-8 top-[1.4rem] text-neutral-500 pointer-events-none" />
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find by name…" aria-label="Find by name" className={`${field} pl-8`} />
              </div>
            )}
            <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2">
              {games.map(row)}
              {programs.length > 0 && (
                <>
                  <button
                    type="button"
                    aria-expanded={others}
                    onClick={() => setOthers((o) => !o)}
                    className="flex items-center gap-1.5 px-3 py-2 text-[12px] text-neutral-400 hover:text-neutral-200 cursor-pointer"
                  >
                    <ChevronDown className={`w-3.5 h-3.5 transition-transform ${others ? "" : "-rotate-90"}`} />
                    Other programs ({programs.length})
                  </button>
                  {others && programs.map(row)}
                </>
              )}
              {!fits.length && <p className="py-8 text-center text-xs text-neutral-500">Nothing by that name.</p>}
            </div>
            <div className="px-5 py-3 border-t border-neutral-800 flex items-center gap-2 shrink-0">
              {error && (
                <p role="alert" className="text-xs text-red-300">
                  {error}
                </p>
              )}
              <button
                type="button"
                onClick={() => setPicked(new Set(picked.size ? [] : fits.filter((f) => f.game || others).map((f) => f.path)))}
                className="mr-auto text-[12px] text-neutral-400 hover:text-neutral-200 cursor-pointer"
              >
                {picked.size ? "Choose none" : "Choose all"}
              </button>
              <button type="button" onClick={onClose} className={plain}>
                Cancel
              </button>
              <button type="button" disabled={busy || !picked.size} onClick={add} className={`${strong} tabular-nums`}>
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {picked.size ? `Add ${picked.size} ${picked.size === 1 ? "game" : "games"}` : "Add"}
              </button>
            </div>
          </>
        )}
      </div>
    </Overlay>
  );
};
