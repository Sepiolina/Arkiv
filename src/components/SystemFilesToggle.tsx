import React from "react";
import { useLeaveOutSystemFiles } from "../systemFilter";
import { Toggle } from "./Toggle";

/** The Clean up page's filter for files that are not the person's own. */
export const SystemFilesToggle: React.FC<{ hint?: string }> = ({ hint }) => {
  const [on, setOn] = useLeaveOutSystemFiles();
  return (
    <div title="DLLs, Windows, installed programs, hidden files, and files inside code projects. Removing those can break things.">
      <Toggle on={on} onChange={setOn} label="Leave out system and app files" hint={hint} />
    </div>
  );
};
