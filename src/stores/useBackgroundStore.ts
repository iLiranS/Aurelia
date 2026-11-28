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
  getImageAssetUrl: (filename: string | null) => string | null;
}

export const useBackgroundStore = create<BackgroundStoreState>((set, get) => ({
  images: [],
  isLoading: false,

  refresh: async () => {
    set({ isLoading: true });
    try {
      const images = await listBackgrounds();
      set({ images });
    } catch (err) {
      console.warn("Failed to list backgrounds:", err);
    } finally {
      set({ isLoading: false });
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

  getImageAssetUrl: (filename: string | null) => {
    if (!filename) return null;
    const match = get().images.find((img) => img.filename === filename);
    if (!match) return null;
    return convertFileSrc(match.path);
  },
}));
