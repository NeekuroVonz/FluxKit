import { useCallback, useState } from "react";
import { useApp, type Bucket } from "../app/state";
import { errorMessage, IMAGE_EXTS, MEDIA_EXTS, pickFiles, pickFolders } from "../lib/api";
import type { FileKind } from "../lib/types";

const FILTERS: Partial<Record<FileKind, { name: string; extensions: string[] }>> = {
  image: { name: "Images", extensions: IMAGE_EXTS },
  pdf: { name: "PDF documents", extensions: ["pdf"] },
  media: { name: "Audio and video", extensions: MEDIA_EXTS },
};

/** "Add files" / "Add folder" handlers for a bucket. */
export function useBrowse(bucket: Bucket, kinds: FileKind[] | "any", single = false) {
  const { addPaths, notify } = useApp();
  const filter = kinds === "any" || kinds.length !== 1 ? undefined : FILTERS[kinds[0]];

  const files = useCallback(async () => {
    try {
      await addPaths(bucket, await pickFiles(filter), kinds, single);
    } catch (e) {
      notify("error", errorMessage(e));
    }
  }, [addPaths, bucket, filter, kinds, notify, single]);

  const folder = useCallback(async () => {
    try {
      await addPaths(bucket, await pickFolders(), kinds, single);
    } catch (e) {
      notify("error", errorMessage(e));
    }
  }, [addPaths, bucket, kinds, notify, single]);

  return { files, folder };
}

/** Optional output folder; null = next to each original. */
export function useOutputDir() {
  const { notify } = useApp();
  const [dir, setDir] = useState<string | null>(null);
  const pick = useCallback(async () => {
    try {
      const [picked] = await pickFolders();
      if (picked) setDir(picked);
    } catch (e) {
      notify("error", errorMessage(e));
    }
  }, [notify]);
  return { dir, pick, reset: () => setDir(null) };
}
