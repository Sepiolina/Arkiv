import React, { useEffect, useMemo, useRef, useState } from "react";
import { Gamepad2, MoreHorizontal, Play, Plus, Search, Sparkles, Star, Unplug, X } from "lucide-react";
import { addGames, errorMessage, isTauri, pickFile, playGame, updateGame } from "../api";
import { ErrorState } from "../components/ErrorState";
import { FindGamesDialog, GameDialog } from "../components/GameDialogs";
import { GamePictureBox } from "../components/GamePictureBox";
import { usePageShown } from "../components/KeepAlive";
import { PageSkeleton } from "../components/Skeleton";
import { matchesQuery, parseQuery } from "../find";
import { keepGames, loadGames, useGames } from "../gamesStore";
import { useToast } from "../toast";
import type { Game } from "../types";
import { timeAgo } from "./Drives";

/** Favorites first, then what was played last, then by name. */
export const inOrder = (games: Game[]) =>
  [...games].sort(
    (a, b) =>
      Number(b.favorite) - Number(a.favorite) ||
      (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0) ||
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );

/** A second click within this time is an impatient first one. */
const STARTING_MS = 4000;

export const Games: React.FC = () => {
  const toast = useToast();
  const games = useGames();
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  // The order is made when the page opens, so nothing jumps away under the pointer.
  const [order, setOrder] = useState<number[]>([]);
  const [open, setOpen] = useState<{ id: number; fresh?: boolean } | null>(null);
  const [finding, setFinding] = useState(false);
  const [starting, setStarting] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = () => {
    setError(null);
    loadGames()
      .then((g) => setOrder(inOrder(g).map((x) => x.id)))
      .catch((e) => setError(errorMessage(e)));
  };
  useEffect(() => {
    load();
    return () => clearTimeout(timer.current);
  }, []);
  usePageShown(load);

  const shown = useMemo(() => {
    const place = new Map(order.map((id, i) => [id, i]));
    const q = parseQuery(filter);
    return inOrder(games ?? [])
      .map((g, i) => [place.get(g.id) ?? order.length + i, g] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([, g]) => g)
      .filter((g) => matchesQuery(q, g.name, g.name));
  }, [games, order, filter]);

  const play = async (g: Game) => {
    if (starting === g.id) return;
    if (g.state === "missing") return setOpen({ id: g.id });
    setStarting(g.id);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStarting(null), STARTING_MS);
    try {
      keepGames([await playGame(g.id)]);
      if (!isTauri()) toast.info(`Preview: the app would start ${g.name} now.`);
    } catch (e) {
      setStarting(null);
      toast.error(errorMessage(e));
      void loadGames().catch(() => {});
    }
  };

  const add = async () => {
    setFinding(false);
    if (!isTauri()) return void toast.info("Choosing a file needs the desktop app.");
    const path = await pickFile("Choose the file that starts the game (usually ends in .exe)");
    if (!path) return;
    try {
      const had = new Set((games ?? []).map((g) => g.id));
      const [g] = await addGames([{ path }]);
      keepGames([g]);
      if (had.has(g.id)) toast.info(`${g.name} is on the list already.`);
      setOpen({ id: g.id, fresh: !had.has(g.id) });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const star = async (g: Game) => {
    try {
      keepGames([await updateGame(g.id, { favorite: !g.favorite })]);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const chosen = open && games?.find((g) => g.id === open.id);
  const addButton = "inline-flex items-center gap-1.5 rounded-lg font-medium transition-colors cursor-pointer";

  return (
    <div id="page-games" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200">
      <header className="px-5 py-3 border-b border-neutral-800 bg-neutral-900/40 flex flex-wrap items-center gap-x-3 gap-y-2 shrink-0">
        <h1 className="text-base font-semibold text-neutral-100">Games</h1>
        {!!games?.length && (
          <>
            <div className="relative flex-1 min-w-[9rem] max-w-xs">
              <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                data-page-filter
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && filter.trim() && shown[0]) void play(shown[0]);
                  if (e.key === "Escape") setFilter("");
                }}
                placeholder="Find a game…"
                aria-label="Find a game"
                className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
              />
              {filter && (
                <button type="button" aria-label="Clear" onClick={() => setFilter("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={() => setFinding(true)} className={`${addButton} px-3 py-1.5 text-xs bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-200`}>
                <Sparkles className="w-3.5 h-3.5 text-emerald-400" /> Find games
              </button>
              <button type="button" onClick={add} className={`${addButton} px-3 py-1.5 text-xs bg-emerald-600 hover:bg-emerald-500 text-white`}>
                <Plus className="w-3.5 h-3.5" /> Add a game
              </button>
            </div>
          </>
        )}
      </header>

      {error ? (
        <div className="p-5">
          <ErrorState title="Couldn't load your games" message={error} onRetry={load} />
        </div>
      ) : games === null ? (
        <PageSkeleton />
      ) : games.length === 0 ? (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center text-center p-6 gap-4">
          <Gamepad2 className="w-12 h-12 text-emerald-400 shrink-0" />
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-neutral-100">Your games in one place</h2>
            <p className="text-xs text-neutral-400 max-w-sm">Put your games and programs here, then start them with one click. Nothing is moved.</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2.5">
            <button type="button" onClick={() => setFinding(true)} className={`${addButton} px-5 py-2.5 text-sm bg-emerald-600 hover:bg-emerald-500 text-white`}>
              <Sparkles className="w-4 h-4" /> Find my games
            </button>
            <button type="button" onClick={add} className={`${addButton} px-5 py-2.5 text-sm bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-100`}>
              <Plus className="w-4 h-4" /> Choose a game
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {shown.length === 0 && <p className="py-10 text-center text-xs text-neutral-500">No game by that name.</p>}
          <ul className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]">
            {shown.map((g) => (
              <GameCard key={g.id} game={g} starting={starting === g.id} onPlay={() => play(g)} onStar={() => star(g)} onEdit={() => setOpen({ id: g.id })} />
            ))}
          </ul>
        </div>
      )}

      {finding && (
        <FindGamesDialog
          onClose={() => setFinding(false)}
          onPick={add}
          onAdded={(added) => {
            keepGames(added);
            setFinding(false);
            toast.success(added.length === 1 ? `${added[0].name} is on the list.` : `${added.length} games are on the list.`);
          }}
        />
      )}
      {chosen && <GameDialog key={chosen.id} game={chosen} fresh={open?.fresh} onClose={() => setOpen(null)} />}
    </div>
  );
};

const GameCard: React.FC<{ game: Game; starting: boolean; onPlay: () => void; onStar: () => void; onEdit: () => void }> = ({
  game,
  starting,
  onPlay,
  onStar,
  onEdit,
}) => {
  const ready = game.state === "ready";
  const note = starting
    ? "Starting…"
    : game.state === "away"
      ? `Plug in ${game.drive ?? "its drive"}`
      : game.state === "missing"
        ? "Where is it now?"
        : game.lastPlayed
          ? `Played ${timeAgo(game.lastPlayed)}`
          : "Not played yet";
  const corner =
    "absolute top-1.5 p-1.5 rounded-md bg-black/55 text-white hover:bg-black/75 transition-opacity cursor-pointer focus-visible:opacity-100";
  return (
    <li
      className="group relative rounded-xl bg-neutral-900 border border-neutral-800 hover:border-emerald-600 transition-colors overflow-hidden"
      onContextMenu={(e) => {
        e.preventDefault();
        onEdit();
      }}
    >
      <button type="button" onClick={onPlay} aria-label={ready ? `Play ${game.name}` : `${game.name}: ${note}`} className="block w-full text-left cursor-pointer">
        <span className="relative block">
          <GamePictureBox game={game} className={`w-full aspect-[4/5] ${ready ? "" : "opacity-40"}`} />
          <span
            className={`absolute right-2 bottom-2 w-10 h-10 rounded-full flex items-center justify-center shadow-lg transition-transform ${
              ready ? "bg-emerald-600 text-white group-hover:scale-110" : "bg-neutral-800 text-neutral-300"
            }`}
          >
            {game.state === "away" ? <Unplug className="w-4 h-4" /> : ready ? <Play className="w-4 h-4 ml-0.5 fill-current" /> : <Search className="w-4 h-4" />}
          </span>
        </span>
        <span className="block px-3 py-2">
          <span className="block text-[13px] font-semibold text-neutral-100 truncate" title={game.name}>
            {game.name}
          </span>
          <span className={`block text-[12px] truncate ${ready ? "text-neutral-500" : "text-amber-300"}`} role={starting ? "status" : undefined}>
            {note}
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-pressed={game.favorite}
        aria-label={game.favorite ? `${game.name} is a favorite` : `Make ${game.name} a favorite`}
        title={game.favorite ? "Favorite: always first" : "Make it a favorite"}
        onClick={onStar}
        className={`${corner} left-1.5 ${game.favorite ? "" : "opacity-0 group-hover:opacity-100"}`}
      >
        <Star className={`w-3.5 h-3.5 ${game.favorite ? "fill-amber-400 text-amber-400" : ""}`} />
      </button>
      <button type="button" aria-label={`Change ${game.name}`} title="Name, picture and more" onClick={onEdit} className={`${corner} right-1.5 opacity-0 group-hover:opacity-100`}>
        <MoreHorizontal className="w-3.5 h-3.5" />
      </button>
    </li>
  );
};
