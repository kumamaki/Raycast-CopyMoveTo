import { confirmAlert, showHUD, showToast, Toast } from "@raycast/api";

import {
  buildFinderFolderImportPreview,
  countFinderFolderImportStatuses,
  finderFolderImportDestinations,
} from "./domain/finder-folder-import";
import { destinationRepo } from "./repo/destination";
import { createDirectoryPathKey } from "./services/directory-path";
import { getFinderSelection, isAccessibleFolder } from "./services/finder-selection";

export default async function Command() {
  let paths: string[];
  try {
    paths = await getFinderSelection();
  } catch (error) {
    await showToast({
      style: Toast.Style.Failure,
      title: "Could Not Read Finder Selection",
      message: error instanceof Error ? error.message : String(error),
    });
    return;
  }

  if (paths.length === 0) {
    await showToast({
      style: Toast.Style.Failure,
      title: "No Items Selected in Finder",
      message: "Select one or more folders in Finder and try again.",
    });
    return;
  }

  try {
    const existing = await destinationRepo.list();
    const preview = await buildFinderFolderImportPreview(paths, existing, isAccessibleFolder, createDirectoryPathKey());
    const additions = finderFolderImportDestinations(preview);
    const { duplicate, notFolder } = countFinderFolderImportStatuses(preview);
    const skipped = duplicate + notFolder;
    const skippedDetails = `${duplicate} already saved or repeated, ${notFolder} files or inaccessible items.`;

    if (additions.length === 0) {
      await showToast({
        style: Toast.Style.Failure,
        title: "No New Folders to Add",
        message: skippedDetails,
      });
      return;
    }

    const noun = additions.length === 1 ? "Destination" : "Destinations";
    const confirmed = await confirmAlert({
      title: `Add ${additions.length} Finder ${noun}?`,
      message: skipped ? `Skipping ${skipped} items. ${skippedDetails}` : undefined,
      primaryAction: { title: "Add" },
      dismissAction: { title: "Cancel" },
    });
    if (!confirmed) return;

    const stillAccessible = await Promise.all(additions.map((destination) => isAccessibleFolder(destination.path)));
    if (stillAccessible.some((accessible) => !accessible)) {
      throw new Error("The selected folders changed or became inaccessible. Select the folders and try again.");
    }

    await destinationRepo.applyChanges(additions.map((after) => ({ after })));
    await showHUD(`Added ${additions.length} ${noun.toLowerCase()}${skipped ? ` · ${skipped} skipped` : ""}`);
  } catch (error) {
    await showToast({
      style: Toast.Style.Failure,
      title: "Could Not Add Finder Folders",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
