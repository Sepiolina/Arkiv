import { describe, expect, it } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RulesEditor, describeRule } from "./RulesEditor";
import { newRule } from "../rules";
import type { OrganizeRule, Tag } from "../types";

const tags: Tag[] = [{ id: 3, name: "Trips", category: "Places", color: "#f00" }];

function Harness({ onState }: { onState: (r: OrganizeRule[], u: string | null) => void }) {
  const [rules, setRules] = useState<OrganizeRule[]>([{ ...newRule(1), name: "Photos", folder: "Photos" }]);
  const [unmatched, setUnmatched] = useState<string | null>(null);
  onState(rules, unmatched);
  return <RulesEditor rules={rules} onRulesChange={setRules} unmatchedFolder={unmatched} onUnmatchedChange={setUnmatched} tags={tags} />;
}

describe("RulesEditor", () => {
  it("edits, reorders and saves a chain to the settings", async () => {
    const user = userEvent.setup();
    let state: [OrganizeRule[], string | null] = [[], null];
    render(<Harness onState={(r, u) => (state = [r, u])} />);

    // A single rule opens expanded. Edit it: placeholder chip, pattern, kind, tag.
    expect(screen.getByRole("button", { name: /Photos/ })).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "{year}" }));
    expect(state[0][0].folder).toBe("Photos{year}");
    await user.type(screen.getByPlaceholderText("^IMG_\\d+|screenshot"), "^img");
    await user.click(screen.getByRole("button", { name: "Images" }));
    await user.selectOptions(screen.getByLabelText("Add a tag condition"), "3");
    expect(state[0][0]).toMatchObject({ namePattern: "^img", kinds: ["image"], tagIds: [3] });

    // Add a second rule and move it to the top.
    await user.click(screen.getByRole("button", { name: /Add a rule/ }));
    expect(state[0]).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Move rule 2 up" }));
    expect(state[0][1].name).toBe("Photos");

    // Catch-all folder.
    await user.click(screen.getByRole("checkbox", { name: /Collect files no rule matches/ }));
    expect(state[1]).toBe("Other");

    // Save the chain; it lands in the app settings.
    await user.type(screen.getByLabelText("Name for these rules"), "Camera roll");
    await user.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(screen.getByText("Saved “Camera roll”")).toBeInTheDocument());
    const saved = JSON.parse(localStorage.getItem("arkiv_config") || "{}");
    expect(saved.ruleChains[0].name).toBe("Camera roll");
    expect(saved.ruleChains[0].rules).toHaveLength(2);
    expect(saved.ruleChains[0].unmatchedFolder).toBe("Other");
  });

  it("summarises conditions in one line", () => {
    const r: OrganizeRule = { ...newRule(1), namePattern: "^img", extensions: ["jpg"], minSize: 1024 * 1024, tagIds: [3], folder: "x" };
    expect(describeRule(r, tags)).toBe("name ~ /^img/ · .jpg · ≥ 1 MB · #Trips");
    expect(describeRule(newRule(1), tags)).toBe("Any file");
  });
});
