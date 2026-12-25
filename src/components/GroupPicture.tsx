import React from "react";
import {
  Briefcase,
  Camera,
  FileText,
  Gamepad2,
  Heart,
  House,
  Music,
  Package,
  Palette,
  PawPrint,
  Plane,
  School,
  Star,
  Wallet,
} from "lucide-react";

type Picture = { id: string; icon: React.ComponentType<{ className?: string }>; tint: string };

/**
 * Pictures for "My groups". They are saved as an emoji but always drawn from
 * Arkiv's own icons: emoji look different on every system, and are empty boxes
 * where no emoji font is installed.
 */
const PICTURES: Picture[] = [
  { id: "⭐", icon: Star, tint: "bg-amber-500/15 text-amber-400" },
  { id: "📸", icon: Camera, tint: "bg-sky-500/15 text-sky-400" },
  { id: "🎵", icon: Music, tint: "bg-pink-500/15 text-pink-400" },
  { id: "📄", icon: FileText, tint: "bg-amber-500/15 text-amber-400" },
  { id: "🎒", icon: School, tint: "bg-orange-500/15 text-orange-400" },
  { id: "💼", icon: Briefcase, tint: "bg-teal-500/15 text-teal-400" },
  { id: "🏠", icon: House, tint: "bg-emerald-500/15 text-emerald-400" },
  { id: "🎮", icon: Gamepad2, tint: "bg-violet-500/15 text-violet-400" },
  { id: "✈️", icon: Plane, tint: "bg-sky-500/15 text-sky-400" },
  { id: "❤️", icon: Heart, tint: "bg-red-500/15 text-red-400" },
  { id: "💰", icon: Wallet, tint: "bg-lime-500/15 text-lime-400" },
  { id: "🎨", icon: Palette, tint: "bg-pink-500/15 text-pink-400" },
  { id: "📦", icon: Package, tint: "bg-orange-500/15 text-orange-400" },
  { id: "🐶", icon: PawPrint, tint: "bg-violet-500/15 text-violet-400" },
];

/** Saved names of the ones Arkiv hands out itself. */
export const PICTURE = { star: "⭐", photos: "📸", music: "🎵", papers: "📄", school: "🎒" };

/** The picture for a saved icon; anything unknown is a star. */
export const groupPicture = (icon?: string | null): Picture => PICTURES.find((p) => p.id === icon) || PICTURES[0];

/** The one after it, going round. */
export const nextPicture = (icon?: string | null): string =>
  PICTURES[(PICTURES.indexOf(groupPicture(icon)) + 1) % PICTURES.length].id;

export const GroupPicture: React.FC<{ icon?: string | null; className?: string }> = ({ icon, className }) => {
  const { id, icon: Icon } = groupPicture(icon);
  return (
    <span className="contents" data-picture={id} aria-hidden>
      <Icon className={className} />
    </span>
  );
};
