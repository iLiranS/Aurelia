import React, { useEffect } from "react";
import { FolderOpen, ImageOff, ImagePlus, RefreshCw, Trash2 } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openBackgroundsFolder } from "@/services/tauriApi";
import { useBackgroundStore } from "@/stores/useBackgroundStore";
import { useThemeStore } from "@/stores/useThemeStore";
import type {
  BackdropMode,
  BackdropPresetId,
  ImageFilterId,
  StageBackdropConfig,
} from "@/types/backdrop";

interface BackgroundPickerProps {
  value: StageBackdropConfig;
  onChange: (next: StageBackdropConfig) => void;
}

const MODE_OPTIONS: ReadonlyArray<{ id: BackdropMode; label: string }> = [
  { id: "preset", label: "Preset" },
  { id: "image", label: "Image" },
  { id: "minimal", label: "Minimal" },
];

const PRESET_OPTIONS: ReadonlyArray<{ id: BackdropPresetId; label: string }> = [
  { id: "aurora", label: "Aurora" },
  { id: "liquid-silk", label: "Liquid Silk" },
  { id: "starfield", label: "Starfield" },
];

const FILTER_OPTIONS: ReadonlyArray<{ id: ImageFilterId; label: string }> = [
  { id: "clean", label: "Clean" },
  { id: "frosted", label: "Frosted" },
  { id: "reeded", label: "Reeded" },
  { id: "night-film", label: "Night Film" },
  { id: "halftone", label: "Halftone" },
  { id: "crt-split", label: "CRT Split" },
];

export const BackgroundPicker: React.FC<BackgroundPickerProps> = ({
  value,
  onChange,
}) => {
  const images = useBackgroundStore((s) => s.images);
  const isLoading = useBackgroundStore((s) => s.isLoading);
  const refresh = useBackgroundStore((s) => s.refresh);
  const importImage = useBackgroundStore((s) => s.importImage);
  const deleteImage = useBackgroundStore((s) => s.deleteImage);
  const getImageThumbUrl = useBackgroundStore((s) => s.getImageThumbUrl);

  const leftHandColor = useThemeStore((s) => s.leftHandColor);
  const rightHandColor = useThemeStore((s) => s.rightHandColor);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleUpload = async () => {
    try {
      const imported = await importImage();
      if (imported) {
        onChange({
          ...value,
          mode: "image",
          imageFile: imported.filename,
        });
      }
    } catch (err) {
      console.warn("Failed to import background image:", err);
    }
  };

  const handleDelete = async (
    e: React.MouseEvent,
    filename: string
  ) => {
    e.stopPropagation();
    try {
      await deleteImage(filename);
      if (value.imageFile === filename) {
        onChange({ ...value, imageFile: null });
      }
    } catch (err) {
      console.warn("Failed to delete background image:", err);
    }
  };

  return (
    <div className="space-y-2.5">
      {/* Mode Segmented Bar */}
      <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-black/40 border border-white/[0.08]">
        {MODE_OPTIONS.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => onChange({ ...value, mode: m.id })}
            className={`py-1 text-[11px] font-medium rounded-lg cursor-pointer transition-all liquid-glass-segment ${
              value.mode === m.id
                ? "liquid-glass-segment-active text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* Procedural Presets */}
      {value.mode === "preset" && (
        <div className="grid grid-cols-3 gap-1.5">
          {PRESET_OPTIONS.map((preset) => {
            const active = value.presetId === preset.id;
            const dotGradient =
              preset.id === "starfield"
                ? `radial-gradient(circle at 35% 35%, #e2e8f0, ${leftHandColor}88 70%, #09090b)`
                : preset.id === "liquid-silk"
                  ? `linear-gradient(135deg, ${leftHandColor}, ${rightHandColor})`
                  : `linear-gradient(160deg, ${rightHandColor}, ${leftHandColor})`;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChange({ ...value, presetId: preset.id })}
                className={`h-8 px-2 rounded-xl flex items-center justify-center gap-1.5 text-[11px] font-medium cursor-pointer transition-all liquid-glass-segment ${
                  active
                    ? "liquid-glass-segment-active text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/20"
                  style={{ background: dotGradient }}
                />
                <span className="truncate">{preset.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Custom Image Picker, Filters & Dim */}
      {value.mode === "image" && (
        <div className="space-y-2.5">
          {/* Action Header */}
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-zinc-400">
              Backgrounds
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleUpload}
                className="h-6 px-2 rounded-md liquid-glass-btn text-[10.5px] font-medium text-zinc-300 hover:text-white flex items-center gap-1 cursor-pointer transition-all"
              >
                <ImagePlus className="w-3 h-3 text-primary" />
                <span>Upload</span>
              </button>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => void openBackgroundsFolder().catch(() => {})}
                    aria-label="Open Backgrounds Folder"
                    className="w-6 h-6 rounded-md liquid-glass-btn text-zinc-400 hover:text-white flex items-center justify-center cursor-pointer transition-all"
                  >
                    <FolderOpen className="w-3 h-3" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">
                  <span>Open Backgrounds Folder</span>
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    aria-label="Refresh Backgrounds"
                    className="w-6 h-6 rounded-md liquid-glass-btn text-zinc-400 hover:text-white flex items-center justify-center cursor-pointer transition-all"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${isLoading ? "animate-spin text-primary" : ""}`}
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">
                  <span>Refresh Folder</span>
                </TooltipContent>
              </Tooltip>
            </div>
          </div>

          {/* 3-Column Thumbnail Grid */}
          {images.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.10] bg-black/25 px-3 py-4 text-center text-[11px] text-zinc-400 leading-relaxed">
              Drop images in the Backgrounds folder or click Upload
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-1.5 max-h-36 overflow-y-auto p-0.5">
              {images.map((img) => {
                const selected = value.imageFile === img.filename;
                const thumbUrl = getImageThumbUrl(img);
                return (
                  <div
                    key={img.filename}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      onChange({ ...value, mode: "image", imageFile: img.filename })
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onChange({ ...value, mode: "image", imageFile: img.filename });
                      }
                    }}
                    title={img.filename}
                    className={`group relative aspect-[16/10] rounded-lg overflow-hidden bg-black/50 border cursor-pointer transition-all ${
                      selected
                        ? "border-primary ring-1 ring-primary/80"
                        : "border-white/[0.08] hover:border-white/25"
                    }`}
                  >
                    {thumbUrl !== null ? (
                      <img
                        src={thumbUrl}
                        alt={img.filename}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                      />
                    ) : img.thumbFailed ? (
                      <div className="w-full h-full bg-white/[0.04] flex items-center justify-center text-zinc-500">
                        <ImageOff className="w-4 h-4" />
                      </div>
                    ) : (
                      <div className="w-full h-full bg-white/[0.05] animate-pulse" />
                    )}
                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, img.filename)}
                      aria-label={`Delete ${img.filename}`}
                      className="absolute top-1 right-1 w-5 h-5 rounded-md bg-black/70 text-zinc-300 hover:text-rose-300 hover:bg-black/90 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* 2x3 Style / Filter Grid */}
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-zinc-400">
              Style Filter
            </span>
            <div className="grid grid-cols-3 gap-1">
              {FILTER_OPTIONS.map((f) => {
                const active = value.filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => onChange({ ...value, filter: f.id })}
                    className={`h-7 px-1.5 rounded-lg text-[10.5px] font-medium cursor-pointer transition-all liquid-glass-segment truncate ${
                      active
                        ? "liquid-glass-segment-active text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Filter Strength Slider (hidden for Clean) */}
          {value.filter !== "clean" && (
            <div className="space-y-1.5 pt-0.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-zinc-400">
                  Filter Strength
                </span>
                <span className="text-[10.5px] font-mono tabular-nums text-zinc-300">
                  {Math.round(Math.max(0.15, value.filterStrength) * 100)}%
                </span>
              </div>
              <Slider
                min={0.15}
                max={1}
                step={0.05}
                value={[Math.max(0.15, value.filterStrength)]}
                onValueChange={([filterStrength]) =>
                  onChange({ ...value, filterStrength })
                }
              />
            </div>
          )}

          {/* Backdrop Dim Slider */}
          <div className="space-y-1.5 pt-0.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">
                Backdrop Dim
              </span>
              <span className="text-[10.5px] font-mono tabular-nums text-zinc-300">
                {Math.round(value.dim * 100)}%
              </span>
            </div>
            <Slider
              min={0.2}
              max={0.85}
              step={0.05}
              value={[value.dim]}
              onValueChange={([dim]) => onChange({ ...value, dim })}
            />
          </div>
        </div>
      )}
    </div>
  );
};
