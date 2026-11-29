import React, { useEffect, useState } from "react";
import { ArrowDownToLine, Sparkles } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  RELEASE_NOTES,
  getReleaseNote,
  parseUpdateBody,
} from "@/data/releaseNotes";
import { useUpdateStore } from "@/stores/useUpdateStore";

const LEGACY_PLACEHOLDER_BODY =
  "See the assets below to download Aurelia, or update directly inside the app.";

function formatReleaseDate(dateStr: string | null | undefined): string | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parsed = ymdMatch
    ? new Date(
        Number.parseInt(ymdMatch[1], 10),
        Number.parseInt(ymdMatch[2], 10) - 1,
        Number.parseInt(ymdMatch[3], 10)
      )
    : new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return dateStr;
  }
  return parsed.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export const ReleaseNotesDialog: React.FC = () => {
  const modal = useUpdateStore((s) => s.releaseNotesModal);
  const available = useUpdateStore((s) => s.available);
  const closeReleaseNotesModal = useUpdateStore(
    (s) => s.closeReleaseNotesModal
  );
  const downloadAndInstall = useUpdateStore((s) => s.downloadAndInstall);

  const [selectedVersion, setSelectedVersion] = useState<string>("");

  useEffect(() => {
    if (modal?.mode === "installed") {
      setSelectedVersion(modal.version);
    }
  }, [modal]);

  const isOpen = modal !== null;
  const isAvailableMode = modal?.mode === "available" && available !== null;

  const activeInstalledVersion =
    modal?.mode === "installed"
      ? selectedVersion || modal.version
      : "";
  const installedEntry = activeInstalledVersion
    ? getReleaseNote(activeInstalledVersion)
    : null;

  const rawAvailableBody = available?.body?.trim() ?? "";
  const hasRealAvailableBody =
    rawAvailableBody.length > 0 &&
    rawAvailableBody !== LEGACY_PLACEHOLDER_BODY;
  const availableSections = hasRealAvailableBody
    ? parseUpdateBody(rawAvailableBody)
    : [];
  const availableBundledFallback =
    available && !hasRealAvailableBody
      ? getReleaseNote(available.version)
      : null;

  const displayVersion = isAvailableMode
    ? available.version
    : installedEntry?.version ?? activeInstalledVersion;
  const displayDate = formatReleaseDate(
    isAvailableMode ? available.date : installedEntry?.date
  );

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) closeReleaseNotesModal();
      }}
    >
      <DialogContent className="max-w-md p-0 overflow-hidden">
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-white/[0.06]">
          <div className="flex items-center gap-2 pr-7">
            <div className="w-7 h-7 rounded-lg liquid-glass-accent flex items-center justify-center shrink-0">
              {isAvailableMode ? (
                <ArrowDownToLine className="w-3.5 h-3.5 text-primary" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-primary" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <DialogTitle className="text-sm font-semibold text-zinc-100">
                  {isAvailableMode
                    ? "Update Available"
                    : "What's New in Aurelia"}
                </DialogTitle>
                {displayVersion && (
                  <span className="px-1.5 py-0.5 rounded-md text-[10.5px] font-mono tabular-nums liquid-glass-accent text-primary">
                    v{displayVersion.replace(/^v/i, "")}
                  </span>
                )}
              </div>
              {displayDate && (
                <DialogDescription className="text-[11px] text-zinc-500 mt-0.5">
                  Released {displayDate}
                </DialogDescription>
              )}
            </div>
          </div>

          {!isAvailableMode && RELEASE_NOTES.length > 1 && (
            <div className="flex items-center gap-1 pt-2.5 flex-wrap">
              {RELEASE_NOTES.map((entry) => {
                const isSelected =
                  entry.version ===
                  (installedEntry?.version ?? activeInstalledVersion);
                return (
                  <button
                    key={entry.version}
                    type="button"
                    onClick={() => setSelectedVersion(entry.version)}
                    className={`px-2 py-0.5 rounded-md text-[10.5px] font-mono tabular-nums transition-colors cursor-pointer ${
                      isSelected
                        ? "liquid-glass-segment-active text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]"
                    }`}
                  >
                    v{entry.version}
                  </button>
                );
              })}
            </div>
          )}
        </DialogHeader>

        <ScrollArea className="max-h-72 px-5 py-4">
          {isAvailableMode ? (
            availableSections.length > 0 ? (
              <div className="space-y-3">
                {availableSections.map((section, idx) => (
                  <div key={idx} className="space-y-1.5">
                    {section.heading && (
                      <h4 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-zinc-400">
                        {section.heading}
                      </h4>
                    )}
                    {section.paragraphs.map((paragraph, pIdx) => (
                      <p
                        key={`p-${pIdx}`}
                        className="text-xs text-zinc-300 leading-relaxed"
                      >
                        {paragraph}
                      </p>
                    ))}
                    {section.items.length > 0 && (
                      <ul className="space-y-1.5">
                        {section.items.map((item, itemIdx) => (
                          <li
                            key={itemIdx}
                            className="flex items-start gap-2 text-xs text-zinc-300 leading-relaxed"
                          >
                            <span className="mt-1.5 w-1 h-1 rounded-full bg-primary/80 shrink-0" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            ) : availableBundledFallback ? (
              <div className="space-y-3">
                {availableBundledFallback.summary && (
                  <p className="text-xs text-zinc-300 leading-relaxed">
                    {availableBundledFallback.summary}
                  </p>
                )}
                <ul className="space-y-1.5">
                  {availableBundledFallback.highlights.map((item, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-xs text-zinc-300 leading-relaxed"
                    >
                      <span className="mt-1.5 w-1 h-1 rounded-full bg-primary/80 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs text-zinc-400 leading-relaxed">
                A new version of Aurelia is ready to install.
              </p>
            )
          ) : installedEntry ? (
            <div className="space-y-3">
              {installedEntry.summary && (
                <p className="text-xs text-zinc-300 leading-relaxed">
                  {installedEntry.summary}
                </p>
              )}
              <ul className="space-y-1.5">
                {installedEntry.highlights.map((item, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2 text-xs text-zinc-300 leading-relaxed"
                  >
                    <span className="mt-1.5 w-1 h-1 rounded-full bg-primary/80 shrink-0" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-zinc-400 leading-relaxed">
              No release notes are bundled for v{activeInstalledVersion}.
            </p>
          )}
        </ScrollArea>

        <DialogFooter className="px-5 py-3.5 border-t border-white/[0.06] flex items-center justify-end gap-2">
          {isAvailableMode ? (
            <>
              <button
                type="button"
                onClick={closeReleaseNotesModal}
                className="h-8 px-3 rounded-lg liquid-glass-btn text-xs font-medium text-zinc-300 hover:text-white transition-colors cursor-pointer"
              >
                Later
              </button>
              <button
                type="button"
                onClick={() => {
                  closeReleaseNotesModal();
                  void downloadAndInstall();
                }}
                className="h-8 px-3.5 rounded-lg liquid-glass-accent text-xs font-medium text-primary hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                <span>Download &amp; Install</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={closeReleaseNotesModal}
              className="h-8 px-3.5 rounded-lg liquid-glass-accent text-xs font-medium text-primary hover:text-white transition-colors cursor-pointer"
            >
              Got it
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
