import React from "react";
import { useGamePicture } from "../gamesStore";
import type { Game } from "../types";

/** A color of its own for each name, the same every time. */
const hue = (name: string) => {
  let h = 7;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return h;
};
const initials = (name: string) => {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters = words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]) : [...(words[0] ?? "?")].slice(0, 2);
  return letters.join("").toUpperCase();
};

/** Picture of a game: its cover, its icon on a color, or its initials. */
export const GamePictureBox: React.FC<{ game: Pick<Game, "id" | "name">; className?: string; small?: boolean }> = ({
  game,
  className = "",
  small,
}) => {
  const pic = useGamePicture(game.id);
  const h = hue(game.name);
  return (
    <span
      className={`relative flex items-center justify-center overflow-hidden ${className}`}
      style={{ background: `linear-gradient(160deg, hsl(${h} 38% 34%), hsl(${(h + 40) % 360} 45% 18%))` }}
    >
      {pic ? (
        <img
          key={pic.url.length}
          src={pic.url}
          alt=""
          decoding="async"
          draggable={false}
          className={`thumb-in ${pic.cover ? "w-full h-full object-cover" : small ? "w-3/4 h-3/4 object-contain" : "w-1/2 h-1/2 object-contain drop-shadow-lg"}`}
        />
      ) : pic === null ? (
        <span aria-hidden="true" className={`font-semibold text-white/85 select-none ${small ? "text-[11px]" : "text-3xl tracking-wide"}`}>
          {initials(game.name)}
        </span>
      ) : null}
    </span>
  );
};
