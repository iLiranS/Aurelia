import { create } from "zustand";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { BackgroundImageInfo } from "@/types/backdrop";
import {
  deleteBackgroundImage,
  importBackgroundImage,
  listBackgrounds,
  pickBackgroundImage,
} from "@/services/tauriApi";

interface BackgroundStoreState {
  images: BackgroundImageInfo[];
  isLoading: boolean;

  refresh: () => Promise<void>;
  importImage: () => Promise<BackgroundImageInfo | null>;
  deleteImage: (filename: string) => Promise<void>;
  getImageThumbUrl: (img: BackgroundImageInfo) => string | null;
  getImageAssetUrl: (filename: string | null) => string | null;
}

let refreshSeq = 0;

export const useBackgroundStore = create<BackgroundStoreState>((set, get) => ({
  images: [],
  isLoading: false,

  refresh: async () => {
    const seq = ++refreshSeq;
    set({ isLoading: true });
    try {
      const images = await listBackgrounds();
      if (seq === refreshSeq) {
        set({ images });
      }
    } catch (err) {
      console.warn("Failed to list backgrounds:", err);
    } finally {
      if (seq === refreshSeq) {
        set({ isLoading: false });
      }
    }
  },

  importImage: async () => {
    const sourcePath = await pickBackgroundImage();
    if (!sourcePath) return null;

    const imported = await importBackgroundImage(sourcePath);
    if (!imported) return null;

    await get().refresh();
    return imported;
  },

  deleteImage: async (filename: string) => {
    await deleteBackgroundImage(filename);
    set((state) => ({
      images: state.images.filter((img) => img.filename !== filename),
    }));
  },

  getImageThumbUrl: (img: BackgroundImageInfo) => {
    if (!img.thumbPath) return null;
    return `${convertFileSrc(img.thumbPath)}?v=${img.modifiedMs}`;
  },

  getImageAssetUrl: (filename: string | null) => {
    if (!filename) return null;
    const match = get().images.find((img) => img.filename === filename);
    if (!match) return null;
    return `${convertFileSrc(match.path)}?v=${match.modifiedMs}`;
  },
}));
