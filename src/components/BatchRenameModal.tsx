import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Edit3,
  FileText,
  Hash,
  HelpCircle,
  Layers,
  Loader2,
  PlusCircle,
  Replace,
  Type,
  X,
} from "lucide-react";
import { FileRow } from "../types";

export interface BatchRenameModalProps {
  open: boolean;
  files: FileRow[];
  onClose: () => void;
  onConfirmBatchRename: (operations: Array<{ fileId: number; newName: string }>) => Promise<void>;
}

type RenameMode = "numbering" | "prefix_suffix" | "replace" | "case";

export const BatchRenameModal: React.FC<BatchRenameModalProps> = ({
  open,
  files,
  onClose,
  onConfirmBatchRename,
}) => {
  const [mode, setMode] = useState<RenameMode>("numbering");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Common Options
  const [preserveExt, setPreserveExt] = useState(true);
  const [extCase, setExtCase] = useState<"keep" | "lower" | "upper">("keep");

  // Mode 1: Numbering Pattern state
  const [numberingScheme, setNumberingScheme] = useState<"keep_name" | "custom_name">("keep_name");
  const [customBaseName, setCustomBaseName] = useState("file");
  const [numberingPos, setNumberingPos] = useState<"suffix" | "prefix">("suffix");
  const [startNumber, setStartNumber] = useState(1);
  const [stepNumber, setStepNumber] = useState(1);
  const [paddingDigits, setPaddingDigits] = useState(2); // 01, 02...
  const [separator, setSeparator] = useState<"_" | "-" | "." | " " | "">("_");

  // Mode 2: Prefix & Suffix state
  const [prefixText, setPrefixText] = useState("");
  const [suffixText, setSuffixText] = useState("");

  // Mode 3: Find & Replace state
  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [matchCase, setMatchCase] = useState(false);

  // Mode 4: Case change state
  const [caseType, setCaseType] = useState<"lower" | "upper" | "title" | "first">("lower");

  const initialFocusRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setSubmitError(null);
      setTimeout(() => {
        initialFocusRef.current?.focus();
      }, 80);
    }
  }, [open, mode]);

  // Helper to split filename into base and extension
  const splitName = (filename: string): { base: string; ext: string } => {
    const dotIndex = filename.lastIndexOf(".");
    if (dotIndex > 0) {
      return {
        base: filename.substring(0, dotIndex),
        ext: filename.substring(dotIndex),
      };
    }
    return { base: filename, ext: "" };
  };

  // Helper to format extension according to option
  const formatExt = (ext: string): string => {
    if (!ext) return "";
    if (extCase === "lower") return ext.toLowerCase();
    if (extCase === "upper") return ext.toUpperCase();
    return ext;
  };

  // Helper to format numbering padding
  const formatNumber = (num: number, digits: number): string => {
    const numStr = String(Math.max(0, num));
    return numStr.padStart(digits, "0");
  };

  // Helper for case conversion
  const applyCase = (str: string, type: "lower" | "upper" | "title" | "first"): string => {
    if (type === "lower") return str.toLowerCase();
    if (type === "upper") return str.toUpperCase();
    if (type === "first") {
      return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
    }
    if (type === "title") {
      return str.replace(
        /\w\S*/g,
        (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase()
      );
    }
    return str;
  };

  // Compute live preview of renamed files
  const previewList = useMemo(() => {
    return files.map((file, index) => {
      const { base: origBase, ext: origExt } = splitName(file.name);
      const effectiveExt = preserveExt ? formatExt(origExt) : "";

      let targetBase = origBase;

      if (mode === "numbering") {
        const currentNum = startNumber + index * stepNumber;
        const formattedNum = formatNumber(currentNum, paddingDigits);

        const chosenBase =
          numberingScheme === "custom_name"
            ? (customBaseName.trim() || "file")
            : origBase;

        if (numberingPos === "prefix") {
          targetBase = separator
            ? `${formattedNum}${separator}${chosenBase}`
            : `${formattedNum}${chosenBase}`;
        } else {
          targetBase = separator
            ? `${chosenBase}${separator}${formattedNum}`
            : `${chosenBase}${formattedNum}`;
        }
      } else if (mode === "prefix_suffix") {
        const cleanPrefix = prefixText;
        const cleanSuffix = suffixText;
        targetBase = `${cleanPrefix}${origBase}${cleanSuffix}`;
      } else if (mode === "replace") {
        if (findText) {
          if (matchCase) {
            targetBase = origBase.split(findText).join(replaceText);
          } else {
            const regex = new RegExp(
              findText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
              "gi"
            );
            targetBase = origBase.replace(regex, replaceText);
          }
        }
      } else if (mode === "case") {
        targetBase = applyCase(origBase, caseType);
      }

      const finalName = `${targetBase}${effectiveExt}`;

      let errorMsg: string | null = null;
      if (!targetBase.trim()) {
        errorMsg = "Empty filename";
      } else if (finalName.includes("/") || finalName.includes("\\")) {
        errorMsg = "Contains slash";
      }

      return {
        id: file.id,
        originalName: file.name,
        newName: finalName,
        isChanged: file.name !== finalName,
        error: errorMsg,
      };
    });
  }, [
    files,
    mode,
    preserveExt,
    extCase,
    numberingScheme,
    customBaseName,
    numberingPos,
    startNumber,
    stepNumber,
    paddingDigits,
    separator,
    prefixText,
    suffixText,
    findText,
    replaceText,
    matchCase,
    caseType,
  ]);

  // Conflict Analysis
  const conflictReport = useMemo(() => {
    const nameOccurrences = new Map<string, number>();
    for (const item of previewList) {
      const lower = item.newName.toLowerCase();
      nameOccurrences.set(lower, (nameOccurrences.get(lower) || 0) + 1);
    }

    let duplicateCount = 0;
    let invalidCount = 0;
    let changedCount = 0;

    for (const item of previewList) {
      if (item.isChanged) changedCount++;
      if (item.error) invalidCount++;
      if ((nameOccurrences.get(item.newName.toLowerCase()) || 0) > 1) {
        duplicateCount++;
      }
    }

    return {
      hasDuplicates: duplicateCount > 0,
      duplicateCount,
      hasInvalid: invalidCount > 0,
      invalidCount,
      changedCount,
      canApply: changedCount > 0 && duplicateCount === 0 && invalidCount === 0,
    };
  }, [previewList]);

  // Handle batch execution
  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!conflictReport.canApply || isSubmitting) return;

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const operations = previewList
        .filter((item) => item.isChanged)
        .map((item) => ({
          fileId: item.id,
          newName: item.newName,
        }));

      await onConfirmBatchRename(operations);
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to execute batch rename";
      setSubmitError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Keyboard shortcut listener (Escape & Enter)
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (
        e.key === "Enter" &&
        (e.metaKey || e.ctrlKey) &&
        conflictReport.canApply &&
        !isSubmitting
      ) {
        handleSubmit();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, conflictReport.canApply, isSubmitting]);

  if (!open || files.length === 0) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between bg-neutral-900/95 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-950/60 border border-emerald-800 flex items-center justify-center text-emerald-400">
              <Edit3 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-neutral-100 flex items-center gap-2">
                <span>Batch Rename Files</span>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 border border-neutral-700">
                  {files.length} selected
                </span>
              </h3>
              <p className="text-[11px] text-neutral-400">
                Apply numbering patterns, prefix/suffix additions, or replacements across all items
              </p>
            </div>
          </div>
          <button
            type="button"
            id="btn-close-batch-rename"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Selector Tabs */}
        <div className="px-5 pt-3 border-b border-neutral-800/80 bg-neutral-900/60 shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-2.5">
            <button
              type="button"
              id="tab-mode-numbering"
              onClick={() => setMode("numbering")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                mode === "numbering"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "bg-neutral-800 text-neutral-300 hover:bg-neutral-750 hover:text-white"
              }`}
            >
              <Hash className="w-3.5 h-3.5" />
              <span>Numbering Pattern</span>
            </button>

            <button
              type="button"
              id="tab-mode-prefix-suffix"
              onClick={() => setMode("prefix_suffix")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                mode === "prefix_suffix"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "bg-neutral-800 text-neutral-300 hover:bg-neutral-750 hover:text-white"
              }`}
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>Prefix & Suffix</span>
            </button>

            <button
              type="button"
              id="tab-mode-replace"
              onClick={() => setMode("replace")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                mode === "replace"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "bg-neutral-800 text-neutral-300 hover:bg-neutral-750 hover:text-white"
              }`}
            >
              <Replace className="w-3.5 h-3.5" />
              <span>Find & Replace</span>
            </button>

            <button
              type="button"
              id="tab-mode-case"
              onClick={() => setMode("case")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                mode === "case"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "bg-neutral-800 text-neutral-300 hover:bg-neutral-750 hover:text-white"
              }`}
            >
              <Type className="w-3.5 h-3.5" />
              <span>Change Case</span>
            </button>
          </div>
        </div>

        {/* Scrollable Configuration Panel */}
        <div className="p-5 overflow-y-auto space-y-4 shrink-0 max-h-[300px]">
          {/* Mode 1: Numbering Pattern Form */}
          {mode === "numbering" && (
            <div className="space-y-3.5 bg-neutral-950/50 p-3.5 rounded-xl border border-neutral-800">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-neutral-300 font-medium block mb-1">
                    Naming Scheme
                  </label>
                  <select
                    id="select-numbering-scheme"
                    value={numberingScheme}
                    onChange={(e) =>
                      setNumberingScheme(e.target.value as "keep_name" | "custom_name")
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500"
                  >
                    <option value="keep_name">Keep Original Name + Number</option>
                    <option value="custom_name">Custom Base Name + Number</option>
                  </select>
                </div>

                {numberingScheme === "custom_name" ? (
                  <div>
                    <label className="text-xs text-neutral-300 font-medium block mb-1">
                      Custom Base Name
                    </label>
                    <input
                      ref={initialFocusRef}
                      type="text"
                      id="input-custom-base-name"
                      value={customBaseName}
                      onChange={(e) => setCustomBaseName(e.target.value)}
                      placeholder="e.g. Photo or Invoice"
                      className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500 font-mono"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="text-xs text-neutral-300 font-medium block mb-1">
                      Number Position
                    </label>
                    <select
                      id="select-numbering-pos"
                      value={numberingPos}
                      onChange={(e) => setNumberingPos(e.target.value as "suffix" | "prefix")}
                      className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500"
                    >
                      <option value="suffix">Suffix (End: Name_01.ext)</option>
                      <option value="prefix">Prefix (Start: 01_Name.ext)</option>
                    </select>
                  </div>
                )}
              </div>

              {/* Numeric Pattern Parameters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Start At</label>
                  <input
                    type="number"
                    id="input-start-number"
                    value={startNumber}
                    min={0}
                    max={999999}
                    onChange={(e) => setStartNumber(parseInt(e.target.value, 10) || 0)}
                    className="w-full px-2.5 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500 font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Increment Step</label>
                  <input
                    type="number"
                    id="input-step-number"
                    value={stepNumber}
                    min={1}
                    max={100}
                    onChange={(e) => setStepNumber(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    className="w-full px-2.5 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500 font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Padding Digits</label>
                  <select
                    id="select-padding-digits"
                    value={paddingDigits}
                    onChange={(e) => setPaddingDigits(Number(e.target.value))}
                    className="w-full px-2 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500"
                  >
                    <option value={1}>1 (1, 2, 3)</option>
                    <option value={2}>2 (01, 02, 03)</option>
                    <option value={3}>3 (001, 002, 003)</option>
                    <option value={4}>4 (0001, 0002)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-neutral-400 block mb-1">Separator</label>
                  <select
                    id="select-separator"
                    value={separator}
                    onChange={(e) => setSeparator(e.target.value as "_" | "-" | "." | " " | "")}
                    className="w-full px-2 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500"
                  >
                    <option value="_">_ (Underscore)</option>
                    <option value="-">- (Hyphen)</option>
                    <option value=".">. (Dot)</option>
                    <option value=" ">Space</option>
                    <option value="">None</option>
                  </select>
                </div>
              </div>

              {/* Numbering Format Preview Pill */}
              <div className="text-[11px] text-neutral-400 flex items-center justify-between pt-1 border-t border-neutral-800/80">
                <span>Pattern Format Pattern:</span>
                <span className="font-mono text-emerald-400 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-800/80">
                  {numberingScheme === "custom_name"
                    ? `${customBaseName || "file"}${separator}${formatNumber(startNumber, paddingDigits)}.ext`
                    : numberingPos === "suffix"
                    ? `[Name]${separator}${formatNumber(startNumber, paddingDigits)}.ext`
                    : `${formatNumber(startNumber, paddingDigits)}${separator}[Name].ext`}
                </span>
              </div>
            </div>
          )}

          {/* Mode 2: Prefix & Suffix Form */}
          {mode === "prefix_suffix" && (
            <div className="space-y-3.5 bg-neutral-950/50 p-3.5 rounded-xl border border-neutral-800">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-neutral-300 font-medium block mb-1">
                    Add Prefix (Prepend to Name)
                  </label>
                  <input
                    ref={initialFocusRef}
                    type="text"
                    id="input-prefix-text"
                    value={prefixText}
                    onChange={(e) => setPrefixText(e.target.value)}
                    placeholder="e.g. 2026_ or Draft_"
                    className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500 font-mono"
                  />
                  <span className="text-[10px] text-neutral-500 mt-1 block">
                    Placed at the very beginning of the filename
                  </span>
                </div>

                <div>
                  <label className="text-xs text-neutral-300 font-medium block mb-1">
                    Add Suffix (Append to Name)
                  </label>
                  <input
                    type="text"
                    id="input-suffix-text"
                    value={suffixText}
                    onChange={(e) => setSuffixText(e.target.value)}
                    placeholder="e.g. _v2 or _backup"
                    className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500 font-mono"
                  />
                  <span className="text-[10px] text-neutral-500 mt-1 block">
                    Placed before the file extension (e.g. Name_v2.pdf)
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Mode 3: Find & Replace Form */}
          {mode === "replace" && (
            <div className="space-y-3.5 bg-neutral-950/50 p-3.5 rounded-xl border border-neutral-800">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-neutral-300 font-medium block mb-1">
                    Find Text
                  </label>
                  <input
                    ref={initialFocusRef}
                    type="text"
                    id="input-find-text"
                    value={findText}
                    onChange={(e) => setFindText(e.target.value)}
                    placeholder="Text to replace..."
                    className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500 font-mono"
                  />
                </div>

                <div>
                  <label className="text-xs text-neutral-300 font-medium block mb-1">
                    Replace With
                  </label>
                  <input
                    type="text"
                    id="input-replace-text"
                    value={replaceText}
                    onChange={(e) => setReplaceText(e.target.value)}
                    placeholder="New text..."
                    className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 focus:outline-hidden focus:border-emerald-500 font-mono"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="checkbox-match-case"
                  checked={matchCase}
                  onChange={(e) => setMatchCase(e.target.checked)}
                  className="rounded bg-neutral-800 border-neutral-700 text-emerald-600 focus:ring-0 cursor-pointer"
                />
                <label
                  htmlFor="checkbox-match-case"
                  className="text-xs text-neutral-300 cursor-pointer"
                >
                  Match Case (Case-sensitive replacement)
                </label>
              </div>
            </div>
          )}

          {/* Mode 4: Change Case Form */}
          {mode === "case" && (
            <div className="space-y-3 bg-neutral-950/50 p-3.5 rounded-xl border border-neutral-800">
              <label className="text-xs text-neutral-300 font-medium block">
                Target Letter Case
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { id: "lower", label: "lowercase", sample: "photo_sample.jpg" },
                  { id: "upper", label: "UPPERCASE", sample: "PHOTO_SAMPLE.JPG" },
                  { id: "title", label: "Title Case", sample: "Photo_Sample.jpg" },
                  { id: "first", label: "Capitalize first", sample: "Photo_sample.jpg" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCaseType(opt.id as typeof caseType)}
                    className={`p-2 rounded-lg border text-left transition-colors cursor-pointer ${
                      caseType === opt.id
                        ? "bg-emerald-950/50 border-emerald-600 text-emerald-300"
                        : "bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="text-[10px] opacity-75 font-mono truncate">{opt.sample}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Shared Options Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-300 bg-neutral-850/50 px-3 py-2 rounded-lg border border-neutral-800">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                id="checkbox-preserve-ext"
                checked={preserveExt}
                onChange={(e) => setPreserveExt(e.target.checked)}
                className="rounded bg-neutral-800 border-neutral-700 text-emerald-600 focus:ring-0 cursor-pointer"
              />
              <span className="font-medium text-neutral-200">Preserve file extensions</span>
              <span className="text-[10px] text-neutral-400">
                (Prevents modifying .png, .pdf, etc.)
              </span>
            </label>

            {preserveExt && (
              <div className="flex items-center gap-2 text-[11px]">
                <span className="text-neutral-400">Extension case:</span>
                <select
                  value={extCase}
                  onChange={(e) => setExtCase(e.target.value as "keep" | "lower" | "upper")}
                  className="px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs focus:outline-hidden"
                >
                  <option value="keep">Keep as-is</option>
                  <option value="lower">.lowercase</option>
                  <option value="upper">.UPPERCASE</option>
                </select>
              </div>
            )}
          </div>
        </div>

        {/* Live Preview List Section */}
        <div className="flex-1 flex flex-col min-h-0 border-t border-neutral-800 bg-neutral-950/60 p-4">
          <div className="flex items-center justify-between mb-2 shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-neutral-200">
                Live Rename Preview ({previewList.length} files)
              </span>
              <span className="text-[11px] font-mono text-emerald-400 bg-emerald-950/80 px-2 py-0.5 rounded border border-emerald-800/60">
                {conflictReport.changedCount} will be renamed
              </span>
            </div>

            {/* Quick status summary */}
            {conflictReport.hasDuplicates && (
              <span className="text-[11px] text-red-400 bg-red-950/80 border border-red-800 px-2 py-0.5 rounded flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                Duplicate names detected
              </span>
            )}
            {conflictReport.hasInvalid && (
              <span className="text-[11px] text-red-400 bg-red-950/80 border border-red-800 px-2 py-0.5 rounded flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                Invalid name format
              </span>
            )}
          </div>

          {/* Conflict Alert Banner */}
          {conflictReport.hasDuplicates && (
            <div className="p-2.5 rounded-lg bg-red-950/70 border border-red-800 text-xs text-red-300 flex items-center gap-2 mb-2 shrink-0">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
              <span>
                Multiple files in this selection would result in the exact same filename. Please add a
                numbering pattern or change parameters to ensure uniqueness.
              </span>
            </div>
          )}

          {submitError && (
            <div className="p-2.5 rounded-lg bg-red-950/70 border border-red-800 text-xs text-red-300 flex items-center justify-between gap-2 mb-2 shrink-0">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
                <span>{submitError}</span>
              </div>
              <button
                type="button"
                onClick={() => setSubmitError(null)}
                className="text-red-400 hover:text-red-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Preview Table */}
          <div className="flex-1 min-h-[140px] max-h-56 overflow-y-auto rounded-lg border border-neutral-800 divide-y divide-neutral-800/80 bg-neutral-900/80 text-xs font-mono">
            {previewList.map((item, idx) => {
              const hasConflict =
                previewList.filter(
                  (p) => p.newName.toLowerCase() === item.newName.toLowerCase()
                ).length > 1;

              return (
                <div
                  key={item.id}
                  className={`px-3 py-2 flex items-center justify-between gap-3 transition-colors ${
                    hasConflict || item.error
                      ? "bg-red-950/30"
                      : item.isChanged
                      ? "hover:bg-neutral-850"
                      : "opacity-60 hover:opacity-90"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1 truncate">
                    <span className="text-[10px] text-neutral-500 w-5 text-right shrink-0">
                      {idx + 1}.
                    </span>
                    <span className="text-neutral-400 truncate max-w-[200px]" title={item.originalName}>
                      {item.originalName}
                    </span>
                    <ArrowRight className="w-3 h-3 text-neutral-600 shrink-0 mx-1" />
                    <span
                      className={`font-medium truncate ${
                        hasConflict || item.error
                          ? "text-red-400 font-bold"
                          : item.isChanged
                          ? "text-emerald-300"
                          : "text-neutral-400"
                      }`}
                      title={item.newName}
                    >
                      {item.newName}
                    </span>
                  </div>

                  {/* Badges */}
                  <div className="shrink-0 flex items-center gap-1.5 text-[10px]">
                    {hasConflict && (
                      <span className="px-1.5 py-0.5 rounded bg-red-950 text-red-400 border border-red-800">
                        duplicate
                      </span>
                    )}
                    {item.error && (
                      <span className="px-1.5 py-0.5 rounded bg-red-950 text-red-400 border border-red-800">
                        {item.error}
                      </span>
                    )}
                    {!hasConflict && !item.error && item.isChanged && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-800 flex items-center gap-1">
                        <Check className="w-2.5 h-2.5" />
                        renamed
                      </span>
                    )}
                    {!hasConflict && !item.error && !item.isChanged && (
                      <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-500">
                        unchanged
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-neutral-800 flex items-center justify-between bg-neutral-900/90 shrink-0">
          <div className="text-[11px] text-neutral-400">
            Recorded in operation log · Undo available in Settings
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              id="btn-batch-rename-cancel"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              id="btn-batch-rename-apply"
              disabled={!conflictReport.canApply || isSubmitting}
              onClick={() => handleSubmit()}
              className="flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:hover:bg-emerald-600 text-white font-medium shadow-xs transition-all cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Renaming...</span>
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>
                    Apply Batch Rename ({conflictReport.changedCount} files)
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
