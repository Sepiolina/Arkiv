import React, { useMemo } from "react";
import { matchedParts, parseQuery } from "../find";

/** Text with the parts that were searched for marked. */
export const Marked: React.FC<{ text: string; query?: string }> = ({ text, query }) => {
  const parts = useMemo(() => (query?.trim() ? matchedParts(parseQuery(query), text) : []), [text, query]);
  if (!parts.length) return <>{text}</>;
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [a, b] of parts) {
    if (a > at) out.push(text.slice(at, a));
    out.push(
      <mark key={a} className="bg-emerald-500/25 text-inherit rounded-[3px]">
        {text.slice(a, b)}
      </mark>,
    );
    at = b;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
};
